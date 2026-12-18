import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { promisify } from 'node:util';
import type { LocalCandidate, ScanPathInfo, ScanResult } from '../../shared/types';
import { describeCredential, parseAuthJson } from './credential';
import { resolveCodexLocations } from './paths';
import type { StoredAccount } from './store';

const execFileAsync = promisify(execFile);
const MAX_AUTH_FILE_BYTES = 1_000_000;

export interface CandidatePayload {
  path: string;
  origin: string;
  raw: string;
  modifiedAt?: string;
}

export interface LocalScannerOptions {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  homeDir?: string;
  now?: () => Date;
  readKeychain?: () => Promise<string | null>;
}

async function defaultReadKeychain(): Promise<string | null> {
  try {
    const { stdout } = await execFileAsync('security', ['find-generic-password', '-s', 'Codex Auth', '-w'], {
      timeout: 2500,
      maxBuffer: MAX_AUTH_FILE_BYTES
    });
    const value = stdout.trim();
    return value || null;
  } catch {
    return null;
  }
}

/**
 * Read-only scanner for local Codex credentials.
 * Candidate tokens never leave the main process; only sanitized summaries are returned to the UI.
 */
export class LocalScanner {
  private readonly env: NodeJS.ProcessEnv;
  private readonly platform: NodeJS.Platform;
  private readonly homeDir: string;
  private readonly now: () => Date;
  private readonly readKeychain?: () => Promise<string | null>;
  private pending = new Map<string, CandidatePayload>();

  constructor(options: LocalScannerOptions = {}) {
    this.env = options.env ?? process.env;
    this.platform = options.platform ?? process.platform;
    this.homeDir = options.homeDir ?? '';
    this.now = options.now ?? (() => new Date());
    this.readKeychain = options.readKeychain;
  }

  locations() {
    return resolveCodexLocations(this.env, this.platform, this.homeDir || homedir());
  }

  getCodexPaths(): string[] {
    return this.locations().map((location) => location.path);
  }

  takeCandidate(id: string): CandidatePayload | undefined {
    return this.pending.get(id);
  }

  private buildCandidate(
    raw: string,
    meta: { id: string; path: string; origin: string; modifiedAt?: string; sizeBytes?: number },
    existing: StoredAccount[]
  ): LocalCandidate {
    const parsed = parseAuthJson(raw);
    if (!parsed.ok) {
      const invalid: LocalCandidate = {
        id: meta.id,
        path: meta.path,
        origin: meta.origin,
        authMode: 'oauth',
        status: 'invalid',
        error: parsed.error
      };
      if (meta.modifiedAt) invalid.modifiedAt = meta.modifiedAt;
      if (meta.sizeBytes !== undefined) invalid.sizeBytes = meta.sizeBytes;
      return invalid;
    }

    const { payload, authMode } = parsed.value;
    const info = describeCredential(payload, authMode);
    const accountId = info.accountId?.toLowerCase();
    const email = info.email?.toLowerCase();

    let matched: StoredAccount | undefined;
    if (authMode === 'api_key') {
      matched = existing.find(
        (account) => account.authMode === 'api_key' && account.sourcePath && account.sourcePath.toLowerCase() === meta.path.toLowerCase()
      );
    } else {
      if (accountId) {
        matched = existing.find((account) => account.authMode === 'oauth' && account.accountId?.toLowerCase() === accountId);
      }
      if (!matched && email) {
        matched = existing.find(
          (account) =>
            account.authMode === 'oauth' &&
            account.email?.toLowerCase() === email &&
            (!accountId || !account.accountId)
        );
      }
    }

    const candidate: LocalCandidate = {
      id: meta.id,
      path: meta.path,
      origin: meta.origin,
      authMode,
      status: matched ? 'update' : 'new'
    };
    if (meta.modifiedAt) candidate.modifiedAt = meta.modifiedAt;
    if (meta.sizeBytes !== undefined) candidate.sizeBytes = meta.sizeBytes;
    if (info.email) candidate.email = info.email;
    if (info.name) candidate.name = info.name;
    if (info.accountId) candidate.accountId = info.accountId;
    if (info.planType) candidate.planType = info.planType;
    if (info.tokenExpiresAt) candidate.tokenExpiresAt = info.tokenExpiresAt;
    if (matched) candidate.existingAccountId = matched.id;

    this.pending.set(meta.id, {
      path: meta.path,
      origin: meta.origin,
      raw,
      ...(meta.modifiedAt ? { modifiedAt: meta.modifiedAt } : {})
    });
    return candidate;
  }

  async scan(existing: StoredAccount[]): Promise<ScanResult> {
    const locations = this.locations();
    const paths: ScanPathInfo[] = [];
    const candidates: LocalCandidate[] = [];
    this.pending = new Map();

    for (const location of locations) {
      if (location.kind === 'keychain') {
        const reader = this.readKeychain ?? (this.platform === 'darwin' ? defaultReadKeychain : undefined);
        if (!reader) continue;
        const raw = await reader().catch(() => null);
        if (!raw) {
          paths.push({ path: location.path, origin: location.origin, exists: false, note: '未发现 Codex Auth 钥匙串条目' });
          continue;
        }
        paths.push({ path: location.path, origin: location.origin, exists: true, readable: true });
        const id = createHash('sha256').update(`keychain|${raw}`).digest('hex').slice(0, 24);
        candidates.push(this.buildCandidate(raw, { id, path: location.path, origin: location.origin }, existing));
        continue;
      }

      let stat;
      try {
        stat = await fs.stat(location.path);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') {
          paths.push({ path: location.path, origin: location.origin, exists: false });
        } else {
          paths.push({ path: location.path, origin: location.origin, exists: true, readable: false, note: '无法读取文件信息' });
        }
        continue;
      }

      if (!stat.isFile()) {
        paths.push({ path: location.path, origin: location.origin, exists: true, readable: false, note: '目标不是文件' });
        continue;
      }
      if (stat.size > MAX_AUTH_FILE_BYTES) {
        paths.push({ path: location.path, origin: location.origin, exists: true, readable: false, note: '文件超过 1 MB，已跳过' });
        continue;
      }

      let raw: string;
      try {
        raw = await fs.readFile(location.path, 'utf8');
      } catch {
        paths.push({ path: location.path, origin: location.origin, exists: true, readable: false, note: '读取失败，请检查文件权限' });
        continue;
      }
      paths.push({ path: location.path, origin: location.origin, exists: true, readable: true });
      const id = createHash('sha256').update(`${location.path}|${raw}`).digest('hex').slice(0, 24);
      candidates.push(
        this.buildCandidate(
          raw,
          { id, path: location.path, origin: location.origin, modifiedAt: stat.mtime.toISOString(), sizeBytes: stat.size },
          existing
        )
      );
    }

    return { candidates, paths, scannedAt: this.now().toISOString() };
  }
}
