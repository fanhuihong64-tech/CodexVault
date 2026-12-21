import { promises as fs } from 'node:fs';
import { dirname, join } from 'node:path';
import type {
  BackupCheckItem,
  BackupCheckReport,
  CloudAccountSummary,
  CloudAccountsView,
  CloudBackupInput,
  CloudBackupResult,
  CloudDeleteInput,
  CloudDeleteResult,
  CloudProgressEvent,
  CloudRestoreInput,
  CloudRestoreResult,
  CloudStatus,
  VaultSnapshot
} from '../../shared/types';
import {
  assertBackupPassphrase,
  BACKUP_VERSION,
  decryptBackupAsync,
  encryptBackupAsync,
  mergeBackupPayloads,
  sha256HexAsync,
  verifyBackupPayload,
  type BackupAccount,
  type BackupPayload
} from './backup';
import {
  LanzouAuthError,
  LanzouClient,
  LanzouError,
  hasLanzouSession,
  normalizeLanzouBaseUrl,
  type LanzouCookie,
  type LanzouFile,
  type LanzouFolder
} from './lanzou-client';
import type { LanzouController } from './lanzou-controller';
import { BackupPassphraseStore } from './passphrase-store';
import type { VaultService } from './service';
import { VaultValidationError, type StoredAccount, type VaultStore } from './store';
import { createZip, readZip } from './zip';

const FOLDER_NAME = 'CodexVault';
const BACKUP_PREFIX = 'CodexVault-';
const KEEP_BACKUPS = 5;

interface StoredCloudConfig {
  username: string;
  displayName?: string;
  uid?: string;
  cookies: LanzouCookie[];
  passphrase?: string;
  folderName: string;
  folderId?: string;
  backupCount?: number;
  lastBackup?: { fileName: string; at: string; size?: number; fileId?: string };
}

export interface CloudServiceOptions {
  store: VaultStore;
  service: VaultService;
  controller: LanzouController;
  dataDir: string;
  appVersion: string;
  baseUrl?: string;
  now?: () => Date;
  onProgress?: (event: CloudProgressEvent) => void;
}

function pad2(value: number): string {
  return String(value).padStart(2, '0');
}

function stampOf(date: Date): string {
  return (
    String(date.getFullYear()) +
    pad2(date.getMonth() + 1) +
    pad2(date.getDate()) +
    '-' +
    pad2(date.getHours()) +
    pad2(date.getMinutes()) +
    pad2(date.getSeconds())
  );
}

function numericId(id: string): number {
  return /^[0-9]+$/.test(id) ? Number(id) : -1;
}

function newestFirst(a: LanzouFile, b: LanzouFile): number {
  const na = numericId(a.id);
  const nb = numericId(b.id);
  if (na >= 0 && nb >= 0 && na !== nb) return nb - na;
  return b.name.localeCompare(a.name);
}

/**
 * Lanzou Cloud backup service: encrypted backup archive (accounts + settings) uploaded to a CodexVault folder,
 * with the five most recent archives kept and automatic session reuse.
 */
export class CloudService {
  private readonly store: VaultStore;
  private readonly service: VaultService;
  private readonly controller: LanzouController;
  private readonly appVersion: string;
  private readonly baseUrl: string;
  private readonly now: () => Date;
  private readonly onProgress?: (event: CloudProgressEvent) => void;
  private readonly configPath: string;
  private readonly passphrases: BackupPassphraseStore;

  constructor(options: CloudServiceOptions) {
    this.store = options.store;
    this.service = options.service;
    this.controller = options.controller;
    this.appVersion = options.appVersion;
    this.baseUrl = normalizeLanzouBaseUrl(options.baseUrl);
    this.now = options.now ?? (() => new Date());
    this.onProgress = options.onProgress;
    this.configPath = join(options.dataDir, 'cloud', 'lanzou.enc');
    this.passphrases = new BackupPassphraseStore({
      dataDir: options.dataDir,
      filePath: join(options.dataDir, 'cloud', 'passphrase.enc'),
      encryptText: (plain) => this.store.encryptText(plain),
      decryptText: (cipher) => this.store.decryptText(cipher),
      now: this.now
    });
  }

  /** Last backup passphrase that worked on this device (system-encrypted, never plaintext on disk). */
  async getSavedPassphrase(): Promise<string | undefined> {
    return this.passphrases.get();
  }

  /** Remembers a passphrase after a successful export/import so later restores do not ask for it again. */
  async rememberPassphrase(passphrase: string): Promise<void> {
    await this.passphrases.save(passphrase);
  }

  private emit(phase: string, message?: string): void {
    const event: CloudProgressEvent = { phase };
    if (message) event.message = message;
    this.onProgress?.(event);
  }

  private async loadConfig(): Promise<StoredCloudConfig | null> {
    try {
      const cipher = await fs.readFile(this.configPath, 'utf8');
      const plain = this.store.decryptText(cipher);
      const parsed = JSON.parse(plain) as Partial<StoredCloudConfig>;
      if (!parsed || typeof parsed.username !== 'string' || !Array.isArray(parsed.cookies)) return null;
      const cookies = parsed.cookies.filter(
        (cookie): cookie is LanzouCookie => !!cookie && typeof cookie.name === 'string' && typeof cookie.value === 'string'
      );
      const config: StoredCloudConfig = {
        username: parsed.username,
        cookies,
        folderName: typeof parsed.folderName === 'string' && parsed.folderName ? parsed.folderName : FOLDER_NAME
      };
      if (typeof parsed.passphrase === 'string' && parsed.passphrase) config.passphrase = parsed.passphrase;
      if (typeof parsed.folderId === 'string' && parsed.folderId) config.folderId = parsed.folderId;
      if (typeof parsed.displayName === 'string' && parsed.displayName) config.displayName = parsed.displayName;
      if (typeof parsed.uid === 'string' && parsed.uid) config.uid = parsed.uid;
      if (typeof parsed.backupCount === 'number' && Number.isFinite(parsed.backupCount)) config.backupCount = parsed.backupCount;
      if (parsed.lastBackup && typeof parsed.lastBackup.fileName === 'string' && typeof parsed.lastBackup.at === 'string') {
        config.lastBackup = parsed.lastBackup;
      }
      return config;
    } catch {
      return null;
    }
  }

  private async saveConfig(config: StoredCloudConfig): Promise<void> {
    await fs.mkdir(dirname(this.configPath), { recursive: true });
    const cipher = this.store.encryptText(JSON.stringify(config));
    const tmp = this.configPath + '.' + process.pid + '.' + Date.now() + '.tmp';
    await fs.writeFile(tmp, cipher, { encoding: 'utf8', mode: 0o600 });
    // Windows can briefly lock the target file (antivirus/indexer); retry rename before falling back to replace.
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await fs.rename(tmp, this.configPath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
          await fs.rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
        if (attempt === 5) {
          try {
            await fs.rm(this.configPath, { force: true });
            await fs.rename(tmp, this.configPath);
            return;
          } catch (fallbackError) {
            await fs.rm(tmp, { force: true }).catch(() => undefined);
            throw fallbackError;
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)));
      }
    }
  }

  async getStatus(): Promise<CloudStatus> {
    const [stored, savedPassphrase] = await Promise.all([this.loadConfig(), this.passphrases.get()]);
    if (!stored) return { connected: false, folderName: FOLDER_NAME, hasPassphrase: Boolean(savedPassphrase) };
    const status: CloudStatus = {
      connected: hasLanzouSession(stored.cookies),
      folderName: stored.folderName || FOLDER_NAME,
      hasPassphrase: Boolean(stored.passphrase || savedPassphrase)
    };
    const displayName = stored.displayName || stored.username;
    if (displayName) status.username = displayName;
    if (stored.uid) status.uid = stored.uid;
    if (stored.folderId) status.folderId = stored.folderId;
    if (typeof stored.backupCount === 'number') status.backupCount = stored.backupCount;
    if (stored.lastBackup) {
      const last: { fileName: string; at: string; size?: number } = {
        fileName: stored.lastBackup.fileName,
        at: stored.lastBackup.at
      };
      if (typeof stored.lastBackup.size === 'number') last.size = stored.lastBackup.size;
      status.lastBackup = last;
    }
    return status;
  }

  async disconnect(): Promise<CloudStatus> {
    await fs.rm(this.configPath, { force: true });
    return this.getStatus();
  }

  /** Cancels an in-flight Lanzou login window (if any). */
  cancel(): void {
    this.controller.cancel();
  }

  private fail(err: unknown): never {
    if (err instanceof VaultValidationError) throw err;
    if (err instanceof LanzouAuthError) throw new VaultValidationError('蓝奏云登录已失效，请重新输入密码连接。');
    if (err instanceof LanzouError) throw new VaultValidationError(err.message || '蓝奏云请求失败。');
    if (err instanceof Error && err.message) throw new VaultValidationError(err.message);
    throw new VaultValidationError('云端操作失败，请重试。');
  }

  /** Network client with the hidden-window challenge solver wired in (share page and download jump page). */
  private createClient(cookies: LanzouCookie[]): LanzouClient {
    return new LanzouClient({
      baseUrl: this.baseUrl,
      cookies,
      solvePage: (url) => this.controller.solveSharePage(url)
    });
  }

  /** Scans the root folders for CodexVault and creates it on first use. */
  private async ensureCloudFolder(client: LanzouClient, name: string): Promise<{ folder: LanzouFolder; created: boolean }> {
    const folders = await client.listFolders('-1');
    const existing = folders.find((folder) => folder.name === name);
    if (existing) return { folder: existing, created: false };
    const created = await client.createFolder('-1', name, 'CodexVault 自动备份');
    return { folder: created, created: true };
  }

  private async resolveContext(input: CloudBackupInput): Promise<{
    config: StoredCloudConfig;
    username: string;
    passphrase: string;
    client: LanzouClient;
  }> {
    const [stored, savedPassphrase] = await Promise.all([this.loadConfig(), this.passphrases.get()]);
    const config: StoredCloudConfig = stored ?? { username: '', cookies: [], folderName: FOLDER_NAME };
    const inputName = typeof input.username === 'string' ? input.username.trim() : '';
    const username = inputName || config.username;
    if (!username) throw new VaultValidationError('请输入蓝奏云账号。');
    const inputPassphrase = typeof input.passphrase === 'string' && input.passphrase.trim() ? input.passphrase : '';
    const passphrase = inputPassphrase || config.passphrase || savedPassphrase || '';
    if (!passphrase) throw new VaultValidationError('请设置备份密码（至少 8 位）。');
    assertBackupPassphrase(passphrase);

    let client = this.createClient(config.username === username ? config.cookies : []);
    let valid = false;
    if (hasLanzouSession(client.getCookies())) {
      try {
        await client.listFolders('-1');
        valid = true;
      } catch (err) {
        if (!(err instanceof LanzouAuthError)) throw err;
      }
    }
    if (!valid) {
      const password = typeof input.password === 'string' ? input.password : '';
      if (!password) throw new VaultValidationError('请输入蓝奏云密码以连接蓝奏云。');
      this.emit('login', '正在连接蓝奏云');
      const cookies = await this.controller.login(username, password);
      if (!hasLanzouSession(cookies)) throw new VaultValidationError('蓝奏云登录未完成，请重试。');
      client = this.createClient(cookies);
      try {
        await client.listFolders('-1');
      } catch (err) {
        if (err instanceof LanzouAuthError) throw new VaultValidationError('蓝奏云登录失败，请检查账号或密码。');
        throw err;
      }
    }
    return { config, username, passphrase, client };
  }

  private backupFiles(files: LanzouFile[]): LanzouFile[] {
    return files
      .filter((file) => file.name.startsWith(BACKUP_PREFIX) && file.name.toLowerCase().endsWith('.zip'))
      .sort(newestFirst);
  }

  private async downloadArchive(
    client: LanzouClient,
    shareUrl: string,
    pwd: string | undefined,
    fileId: string
  ): Promise<Buffer> {
    try {
      return await client.downloadFromShare(shareUrl, pwd, fileId);
    } catch (err) {
      if (err instanceof LanzouError && err.kind === 'challenge') {
        const retryCookies = await this.controller.solveSharePage(shareUrl).catch(() => [] as LanzouCookie[]);
        client.setCookies(retryCookies);
        return await client.downloadFromShare(shareUrl, pwd, fileId);
      }
      throw err;
    }
  }

  /** Downloads one cloud archive with one retry for transient challenge/network failures. */
  private async downloadArchiveForFile(client: LanzouClient, fileId: string): Promise<Buffer> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const share = await client.getShareInfo(fileId);
        return await this.downloadArchive(client, share.shareUrl, share.pwd, fileId);
      } catch (err) {
        lastError = err;
        if (err instanceof LanzouAuthError) throw err;
        if (err instanceof VaultValidationError && /密码错误|已损坏/.test(err.message)) throw err;
      }
    }
    throw lastError instanceof Error ? lastError : new LanzouError('下载蓝奏云文件失败。', 'network');
  }

  private async downloadBackupPayload(client: LanzouClient, file: LanzouFile, passphrase: string): Promise<BackupPayload> {
    const zipBytes = await this.downloadArchiveForFile(client, file.id);
    let entries: Map<string, Buffer>;
    try {
      entries = readZip(zipBytes);
    } catch {
      throw new VaultValidationError('云端备份压缩包无效。');
    }
    const backupFile = entries.get('backup.cvault');
    if (!backupFile) throw new VaultValidationError('云端备份中缺少备份数据。');
    return decryptBackupAsync(backupFile.toString('utf8'), passphrase);
  }

  private findLocalMatch(account: BackupAccount, locals: StoredAccount[]): StoredAccount | undefined {
    const accountId = account.accountId?.toLowerCase();
    const email = account.email?.toLowerCase();
    const byId = locals.find((item) => item.id === account.id);
    if (byId) return byId;
    if (accountId) {
      const byAccount = locals.find((item) => item.authMode === 'oauth' && item.accountId?.toLowerCase() === accountId);
      if (byAccount) return byAccount;
    }
    if (email) {
      return locals.find((item) => item.authMode === account.authMode && item.email?.toLowerCase() === email);
    }
    return undefined;
  }

  private cloudSummary(account: BackupAccount, locals: StoredAccount[]): CloudAccountSummary {
    const local = this.findLocalMatch(account, locals);
    const summary: CloudAccountSummary = {
      key: account.id,
      label: account.label?.trim() || account.name?.trim() || account.email || account.id,
      authMode: account.authMode,
      hasLogin: Boolean(account.secret.login),
      hasTotp: Boolean(account.secret.login?.totpSecret),
      hasRefreshToken: Boolean(account.secret.refreshToken),
      localMatch: Boolean(local)
    };
    if (account.email) summary.email = account.email;
    if (account.accountId) summary.accountId = account.accountId;
    if (account.planType) summary.planType = account.planType;
    if (account.createdAt) summary.createdAt = account.createdAt;
    if (account.updatedAt) summary.updatedAt = account.updatedAt;
    if (account.lastRefreshedAt) summary.lastRefreshedAt = account.lastRefreshedAt;
    if (local) summary.localLabel = local.label?.trim() || local.name?.trim() || local.email || local.id;
    return summary;
  }

  async backup(input: CloudBackupInput): Promise<CloudBackupResult> {
    try {
      const ctx = await this.resolveContext(input);
      this.emit('folder', '正在准备 CodexVault 文件夹');
      const folderInfo = await this.ensureCloudFolder(ctx.client, ctx.config.folderName || FOLDER_NAME);
      const folder = folderInfo.folder;
      const profile = await ctx.client.getProfile();

      this.emit('precheck', '正在检查本地备份数据');
      const localPayload = this.service.buildBackupPayload();
      const precheck = verifyBackupPayload(localPayload, this.now().toISOString());
      if (!precheck.ok) {
        const failed = precheck.items.filter((item) => item.status === 'fail').map((item) => item.label + '：' + item.detail).join('；');
        throw new VaultValidationError('备份前数据检测未通过：' + failed);
      }
      const precheckWarnings = precheck.items.filter((item) => item.status === 'warn').length;
      this.emit('precheck', '备份前检测通过 · ' + localPayload.accounts.length + ' 个账户' + (precheckWarnings ? ' · ' + precheckWarnings + ' 项提示' : ''));

      // Read newest cloud archive and merge accounts so two devices converge into one deduplicated backup.
      this.emit('merge', '正在读取云端备份');
      const cloudBackups = this.backupFiles(await ctx.client.listFiles(folder.id));
      let remotePayload: BackupPayload | null = null;
      if (cloudBackups.length) {
        const latest = cloudBackups[0];
        try {
          remotePayload = await this.downloadBackupPayload(ctx.client, latest, ctx.passphrase);
        } catch (err) {
          if (err instanceof VaultValidationError) {
            if (/密码错误|已损坏/.test(err.message)) {
              throw new VaultValidationError('云端最新备份无法用当前备份密码解密，请使用原备份密码后再同步。');
            }
            throw new VaultValidationError('无法读取云端最新备份进行合并：' + err.message);
          }
          if (err instanceof LanzouAuthError) throw err;
          if (err instanceof LanzouError) throw new VaultValidationError('无法读取云端最新备份进行合并：' + err.message);
          throw err;
        }
        this.emit('merge', '已读取云端 ' + remotePayload.accounts.length + ' 个账户');
      }

      this.emit('pack', '正在生成加密备份');
      const createdAt = this.now();
      const merged = mergeBackupPayloads(localPayload, remotePayload, createdAt);
      const json = await encryptBackupAsync(merged.payload, ctx.passphrase, createdAt);
      const cvaultBytes = Buffer.from(json, 'utf8');
      const expectedSha = await sha256HexAsync(cvaultBytes);
      const fileName = BACKUP_PREFIX + stampOf(createdAt) + '.zip';
      const meta = {
        app: 'CodexVault',
        version: this.appVersion,
        createdAt: createdAt.toISOString(),
        accounts: merged.payload.accounts.length,
        encrypted: true,
        mergedFromCloud: merged.stats.merged,
        mergedAccounts: merged.stats.total
      };
      const zip = createZip(
        [
          { name: 'backup.cvault', data: cvaultBytes },
          { name: 'meta.json', data: Buffer.from(JSON.stringify(meta, null, 2), 'utf8') }
        ],
        createdAt
      );
      this.emit('upload', '正在上传到蓝奏云');
      const uploaded = await ctx.client.uploadFile(folder.id, fileName, zip);
      let backupCount = 1;
      try {
        const files = this.backupFiles(await ctx.client.listFiles(folder.id));
        const keepIds = new Set<string>([uploaded.id, ...files.slice(0, KEEP_BACKUPS).map((file) => file.id)]);
        backupCount = keepIds.size;
        for (const file of files) {
          if (!keepIds.has(file.id)) await ctx.client.deleteFile(file.id).catch(() => undefined);
        }
      } catch {
        // Pruning old backups is best effort; the new backup is already uploaded.
      }

      this.emit('verify', '正在校验云端备份');
      const postItems: BackupCheckItem[] = [];
      try {
        const filesAfter = await ctx.client.listFiles(folder.id);
        const present = filesAfter.find((file) => file.id === uploaded.id) ?? filesAfter.find((file) => file.name === fileName);
        postItems.push({
          id: 'presence',
          label: '云端文件',
          status: present ? 'pass' : 'fail',
          detail: present ? fileName + ' 已写入云端' : '云端列表中未找到 ' + fileName
        });
        let archiveVerified = false;
        let decryptVerified = false;
        let countVerified = false;
        let cloudCount = 0;
        let verifyError = '';
        try {
          const again = await this.downloadArchiveForFile(ctx.client, uploaded.id);
          const againEntries = readZip(again);
          const cloudFile = againEntries.get('backup.cvault');
          if (!cloudFile) verifyError = '云端压缩包缺少 backup.cvault';
          else {
            const digest = await sha256HexAsync(cloudFile);
            archiveVerified = digest === expectedSha;
            if (!archiveVerified) verifyError = '云端备份内容与本机生成内容不一致';
            else {
              const cloudPayload = await decryptBackupAsync(cloudFile.toString('utf8'), ctx.passphrase);
              decryptVerified = true;
              cloudCount = cloudPayload.accounts.length;
              countVerified = cloudCount === merged.payload.accounts.length;
              if (!countVerified) verifyError = '云端账户数量不一致（' + cloudCount + ' / ' + merged.payload.accounts.length + '）';
            }
          }
        } catch (err) {
          verifyError = err instanceof Error ? err.message : '校验失败';
        }
        postItems.push({
          id: 'integrity',
          label: '压缩包完整性',
          status: archiveVerified ? 'pass' : 'fail',
          detail: archiveVerified ? 'SHA-256 与上传内容一致' : verifyError || '压缩包校验失败'
        });
        postItems.push({
          id: 'decrypt',
          label: '可解密性',
          status: decryptVerified ? 'pass' : 'fail',
          detail: decryptVerified ? '备份密码可正确解密' : '无法使用当前备份密码解密'
        });
        postItems.push({
          id: 'account-count',
          label: '账户数量一致',
          status: countVerified ? 'pass' : 'fail',
          detail: countVerified ? cloudCount + ' 个账户与合并结果一致' : verifyError || '账户数量不一致'
        });
      } catch (err) {
        postItems.push({
          id: 'verify',
          label: '备份后检测',
          status: 'fail',
          detail: err instanceof Error ? err.message : '校验失败'
        });
      }
      const postcheck: BackupCheckReport = {
        ok: postItems.every((item) => item.status !== 'fail'),
        checkedAt: this.now().toISOString(),
        items: postItems
      };

      await this.passphrases.save(ctx.passphrase).catch(() => undefined);
      // Bidirectional sync: bring cloud-only / newer accounts into the local vault so both devices converge.
      let localSync: CloudBackupResult['localSync'];
      let localSyncError: string | undefined;
      let syncedSnapshot: VaultSnapshot | undefined;
      if (remotePayload) {
        try {
          const synced = await this.service.mergeCloudAccounts(remotePayload);
          localSync = {
            importedCount: synced.importedCount,
            updatedCount: synced.updatedCount,
            addedAccounts: synced.addedAccounts,
            updatedAccounts: synced.updatedAccounts
          };
          syncedSnapshot = synced.snapshot;
        } catch (err) {
          localSyncError = err instanceof Error ? err.message : '同步云端账户到本机失败';
        }
      }

      const at = createdAt.toISOString();
      const config: StoredCloudConfig = {
        username: ctx.username,
        cookies: ctx.client.getCookies(),
        passphrase: ctx.passphrase,
        folderName: ctx.config.folderName || FOLDER_NAME,
        folderId: folder.id,
        backupCount,
        lastBackup: { fileName, at, size: zip.length, fileId: uploaded.id }
      };
      if (profile.username) config.displayName = profile.username;
      else if (ctx.config.username === ctx.username && ctx.config.displayName) config.displayName = ctx.config.displayName;
      const uid = profile.uid || ctx.config.uid;
      if (uid) config.uid = uid;
      await this.saveConfig(config);
      this.emit('done', postcheck.ok ? '已备份到蓝奏云' : '已备份到蓝奏云，但校验未通过');
      const result: CloudBackupResult = {
        fileName,
        size: zip.length,
        folder: config.folderName,
        at,
        folderCreated: folderInfo.created,
        backupCount,
        merge: {
          merged: merged.stats.merged,
          cloudAccounts: merged.stats.cloudAccounts,
          addedFromCloud: merged.stats.addedFromCloud,
          updatedFromCloud: merged.stats.updatedFromCloud,
          total: merged.stats.total
        },
        precheck,
        postcheck
      };
      if (config.uid) result.uid = config.uid;
      if (localSync) result.localSync = localSync;
      if (localSyncError) result.localSyncError = localSyncError;
      if (syncedSnapshot) result.snapshot = syncedSnapshot;
      return result;
    } catch (err) {
      this.emit('failed');
      this.fail(err);
    }
  }

  private async resolveFolderId(ctx: { config: StoredCloudConfig; username: string; client: LanzouClient }): Promise<string> {
    const stored = ctx.config.username === ctx.username ? ctx.config.folderId : undefined;
    if (stored) return stored;
    const info = await this.ensureCloudFolder(ctx.client, ctx.config.folderName || FOLDER_NAME);
    return info.folder.id;
  }

  private async loadLatestCloudBackup(
    client: LanzouClient,
    folderId: string,
    passphrase: string
  ): Promise<{ file: LanzouFile; payload: BackupPayload } | null> {
    const backups = this.backupFiles(await client.listFiles(folderId));
    if (!backups.length) return null;
    const file = backups[0];
    const payload = await this.downloadBackupPayload(client, file, passphrase);
    return { file, payload };
  }

  /** Real-time view of the accounts stored in the newest cloud backup, annotated with local matches. */
  async listCloudAccounts(input: CloudBackupInput): Promise<CloudAccountsView> {
    try {
      const ctx = await this.resolveContext(input);
      this.emit('list', '正在读取云端凭证');
      const folderId = await this.resolveFolderId(ctx);
      const latest = await this.loadLatestCloudBackup(ctx.client, folderId, ctx.passphrase);
      const checkedAt = this.now().toISOString();
      if (!latest) return { accounts: [], total: 0, checkedAt };
      const locals = this.store.listAccounts();
      const accounts = latest.payload.accounts.map((account) => this.cloudSummary(account, locals));
      const view: CloudAccountsView = {
        fileName: latest.file.name,
        exportedAt: latest.payload.exportedAt,
        accounts,
        total: accounts.length,
        checkedAt
      };
      return view;
    } catch (err) {
      this.fail(err);
    }
  }

  /** Removes one credential from the cloud snapshot (rebuilding the archive and clearing older archives). */
  async deleteCloudAccount(input: CloudDeleteInput): Promise<CloudDeleteResult> {
    try {
      const key = typeof input.key === 'string' ? input.key.trim() : '';
      if (!key) throw new VaultValidationError('请选择要删除的云端凭证。');
      const keepLocal = input.keepLocal !== false;
      const ctx = await this.resolveContext(input);
      this.emit('list', '正在读取云端凭证');
      const folderInfo = await this.ensureCloudFolder(ctx.client, ctx.config.folderName || FOLDER_NAME);
      const folder = folderInfo.folder;
      const existingFiles = this.backupFiles(await ctx.client.listFiles(folder.id));
      if (!existingFiles.length) throw new VaultValidationError('云端还没有可编辑的备份。');
      const payload = await this.downloadBackupPayload(ctx.client, existingFiles[0], ctx.passphrase);
      const target = payload.accounts.find((account) => account.id === key);
      if (!target) throw new VaultValidationError('云端凭证不存在或已被删除。');
      const remaining = payload.accounts.filter((account) => account.id !== key);
      const now = this.now();
      let nextFileName: string | undefined;
      let nextFileId: string | undefined;
      let nextSize = 0;
      if (remaining.length > 0) {
        this.emit('pack', '正在重建云端备份');
        const nextPayload: BackupPayload = {
          version: BACKUP_VERSION,
          exportedAt: now.toISOString(),
          appVersion: payload.appVersion || this.appVersion,
          accounts: remaining
        };
        if (payload.settings) nextPayload.settings = payload.settings;
        const json = await encryptBackupAsync(nextPayload, ctx.passphrase, now);
        nextFileName = BACKUP_PREFIX + stampOf(now) + '.zip';
        const meta = {
          app: 'CodexVault',
          version: this.appVersion,
          createdAt: now.toISOString(),
          accounts: remaining.length,
          encrypted: true,
          edited: true
        };
        const zip = createZip(
          [
            { name: 'backup.cvault', data: Buffer.from(json, 'utf8') },
            { name: 'meta.json', data: Buffer.from(JSON.stringify(meta, null, 2), 'utf8') }
          ],
          now
        );
        this.emit('upload', '正在上传更新后的备份');
        const uploaded = await ctx.client.uploadFile(folder.id, nextFileName, zip);
        nextFileId = uploaded.id;
        nextSize = zip.length;
        this.emit('delete', '正在清理历史备份');
        for (const file of existingFiles) {
          if (file.id !== uploaded.id) await ctx.client.deleteFile(file.id).catch(() => undefined);
        }
      } else {
        this.emit('delete', '正在清理云端备份');
        for (const file of existingFiles) await ctx.client.deleteFile(file.id).catch(() => undefined);
      }

      const localMatch = this.findLocalMatch(target, this.store.listAccounts());
      let snapshot: VaultSnapshot;
      let removedLocal = false;
      let removedLocalName: string | undefined;
      if (localMatch && !keepLocal) {
        removedLocalName = localMatch.label?.trim() || localMatch.email || localMatch.id;
        snapshot = await this.service.removeAccount(localMatch.id);
        removedLocal = true;
      } else {
        snapshot = await this.service.refreshRuntime();
      }

      const config: StoredCloudConfig = {
        username: ctx.username,
        cookies: ctx.client.getCookies(),
        passphrase: ctx.passphrase,
        folderName: ctx.config.folderName || FOLDER_NAME,
        folderId: folder.id,
        backupCount: remaining.length > 0 ? 1 : 0
      };
      if (ctx.config.displayName) config.displayName = ctx.config.displayName;
      if (ctx.config.uid) config.uid = ctx.config.uid;
      if (nextFileName && nextFileId) {
        config.lastBackup = { fileName: nextFileName, at: now.toISOString(), size: nextSize, fileId: nextFileId };
      }
      await this.saveConfig(config);
      await this.passphrases.save(ctx.passphrase).catch(() => undefined);
      const localsAfter = this.store.listAccounts();
      const remainingAccounts = remaining.map((account) => this.cloudSummary(account, localsAfter));
      this.emit('done', '已删除云端凭证');
      const result: CloudDeleteResult = {
        total: remaining.length,
        remainingAccounts,
        deletedAll: remaining.length === 0,
        removedLocal,
        snapshot,
        backupCount: config.backupCount ?? 0
      };
      if (nextFileName) result.fileName = nextFileName;
      if (removedLocalName) result.removedLocalName = removedLocalName;
      return result;
    } catch (err) {
      this.fail(err);
    }
  }

  async restore(input: CloudRestoreInput): Promise<CloudRestoreResult> {
    try {
      const ctx = await this.resolveContext(input);
      this.emit('list', '正在读取云端备份');
      const storedFolderId = ctx.config.username === ctx.username ? ctx.config.folderId : undefined;
      let folderId = storedFolderId;
      let files: LanzouFile[] = [];
      if (folderId) {
        try {
          files = await ctx.client.listFiles(folderId);
        } catch (err) {
          if (err instanceof LanzouAuthError) throw err;
          files = [];
        }
      }
      if (!files.length) {
        const folderInfo = await this.ensureCloudFolder(ctx.client, ctx.config.folderName || FOLDER_NAME);
        folderId = folderInfo.folder.id;
        files = await ctx.client.listFiles(folderId);
      }
      const backups = this.backupFiles(files);
      if (!backups.length) throw new VaultValidationError('云端还没有可恢复的备份。');
      const requested = typeof input.fileName === 'string' && input.fileName ? input.fileName : '';
      const chosen = (requested ? backups.find((file) => file.name === requested) : undefined) ?? backups[0];
      if (!chosen) throw new VaultValidationError('云端没有找到指定的备份文件。');

      this.emit('download', '正在下载 ' + chosen.name);
      const share = await ctx.client.getShareInfo(chosen.id);
      let zipBytes: Buffer;
      try {
        zipBytes = await this.downloadArchive(ctx.client, share.shareUrl, share.pwd, chosen.id);
      } catch (err) {
        if (err instanceof LanzouError) {
          throw new VaultValidationError('从蓝奏云下载备份失败：' + err.message);
        }
        throw err;
      }

      this.emit('restore', '正在恢复账户与设置');
      let entries: Map<string, Buffer>;
      try {
        entries = readZip(zipBytes);
      } catch {
        throw new VaultValidationError('云端备份压缩包无效，无法恢复。');
      }
      const backupFile = entries.get('backup.cvault');
      if (!backupFile) throw new VaultValidationError('云端备份中缺少备份数据。');
      const restored = await this.service.restoreBackup(ctx.passphrase, backupFile.toString('utf8'));
      await this.passphrases.save(ctx.passphrase).catch(() => undefined);
      const config: StoredCloudConfig = {
        username: ctx.username,
        cookies: ctx.client.getCookies(),
        passphrase: ctx.passphrase,
        folderName: ctx.config.folderName || FOLDER_NAME
      };
      if (folderId) config.folderId = folderId;
      config.backupCount = backups.length;
      if (ctx.config.uid) config.uid = ctx.config.uid;
      if (ctx.config.displayName) config.displayName = ctx.config.displayName;
      if (ctx.config.lastBackup) config.lastBackup = ctx.config.lastBackup;
      await this.saveConfig(config);
      this.emit('done', '已从云端恢复');
      return {
        snapshot: restored.snapshot,
        importedCount: restored.importedCount,
        updatedCount: restored.updatedCount,
        fileName: chosen.name,
        addedAccounts: restored.addedAccounts,
        updatedAccounts: restored.updatedAccounts
      };
    } catch (err) {
      this.emit('failed');
      this.fail(err);
    }
  }
}
