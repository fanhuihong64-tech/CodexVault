import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { CodexLogCapabilities } from './types';

/** Files whose stat signature proves the Codex history layer stayed intact across a switch. */
export const CODEX_TRACKED_FILES = [
  'state_5.sqlite',
  'thread_history_1.sqlite',
  'session_index.jsonl',
  '.codex-global-state.json',
  '.codex-global-state.sqlite',
  'config.toml',
  'sqlite/codex.db',
  'turn_metadata_1.sqlite'
] as const;

/** The Codex home shared by the Codex desktop app and CLI on this machine. */
export function resolveSharedCodexHome(env: NodeJS.ProcessEnv = process.env): string {
  const fromEnv = env.CODEX_HOME?.trim();
  return resolve(fromEnv || join(homedir(), '.codex'));
}

export function resolveSharedAuthPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(resolveSharedCodexHome(env), 'auth.json');
}

export interface CodexCapabilityInput {
  env?: NodeJS.ProcessEnv;
  platform?: NodeJS.Platform;
  home?: string;
}

async function fileExists(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isFile();
  } catch {
    return false;
  }
}

async function directoryExists(path: string): Promise<boolean> {
  try {
    return (await fs.stat(path)).isDirectory();
  } catch {
    return false;
  }
}

/** Probes which Codex log artefacts exist instead of trusting a version number. */
export async function detectCodexLogCapabilities(input: CodexCapabilityInput = {}): Promise<CodexLogCapabilities> {
  const env = input.env ?? process.env;
  const platform = input.platform ?? process.platform;
  const home = input.home ?? resolveSharedCodexHome(env);
  const sqliteLogs = await fileExists(join(home, 'logs_2.sqlite'));
  let textLogs = false;
  if (platform === 'win32') {
    const local = env.LOCALAPPDATA?.trim();
    if (local) textLogs = await directoryExists(join(local, 'Codex', 'Logs'));
  }
  return { sqliteLogs, textLogs };
}
