import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export interface CodexLocation {
  path: string;
  origin: string;
  kind: 'file' | 'keychain';
}

/** Locations where Codex CLI / desktop stores its auth.json on Windows, macOS and Linux. */
export function resolveCodexLocations(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform,
  home: string = homedir()
): CodexLocation[] {
  const locations: CodexLocation[] = [];
  const seen = new Set<string>();
  const caseInsensitive = platform === 'win32' || platform === 'darwin';

  const addFile = (filePath: string, origin: string): void => {
    const absolute = resolve(filePath);
    const key = caseInsensitive ? absolute.toLowerCase() : absolute;
    if (seen.has(key)) return;
    seen.add(key);
    locations.push({ path: absolute, origin, kind: 'file' });
  };

  const codexHome = env.CODEX_HOME?.trim();
  if (codexHome) addFile(join(codexHome, 'auth.json'), 'CODEX_HOME');

  addFile(join(home, '.codex', 'auth.json'), '用户目录 · Codex CLI');
  addFile(join(home, '.config', 'codex', 'auth.json'), 'XDG 配置目录');

  if (platform === 'win32') {
    if (env.APPDATA) {
      addFile(join(env.APPDATA, 'Codex', 'auth.json'), 'Codex 桌面应用');
      addFile(join(env.APPDATA, 'OpenAI', 'Codex', 'auth.json'), 'Codex 桌面应用');
    }
  } else if (platform === 'darwin') {
    addFile(join(home, 'Library', 'Application Support', 'Codex', 'auth.json'), 'Codex 桌面应用');
    addFile(join(home, 'Library', 'Application Support', 'OpenAI', 'Codex', 'auth.json'), 'Codex 桌面应用');
    locations.push({ path: '钥匙串 · Codex Auth', origin: 'macOS 钥匙串', kind: 'keychain' });
  }

  return locations;
}

export function defaultVaultPath(dataDir: string): string {
  return join(dataDir, 'vault.json');
}
