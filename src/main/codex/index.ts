import { join } from 'node:path';
import type { CodexEnvironmentInfo } from '../../shared/types';
import { detectCodexLogCapabilities, resolveSharedCodexHome } from './environment';
import { detectInstallations } from './installations';
import type { CodexEnvironmentSnapshot } from './types';

/** Resolves the Codex home, installations (desktop + CLI) and probed log capabilities. */
export async function resolveCodexEnvironment(
  env: NodeJS.ProcessEnv = process.env,
  platform: NodeJS.Platform = process.platform
): Promise<CodexEnvironmentSnapshot> {
  const home = resolveSharedCodexHome(env);
  const [installations, capabilities] = await Promise.all([
    detectInstallations(env, platform),
    detectCodexLogCapabilities({ env, platform, home })
  ]);
  return {
    home,
    authPath: join(home, 'auth.json'),
    configPath: join(home, 'config.toml'),
    installations,
    capabilities
  };
}

export function toCodexEnvironmentInfo(snapshot: CodexEnvironmentSnapshot): CodexEnvironmentInfo {
  const info: CodexEnvironmentInfo = {
    codexHome: snapshot.home,
    cli: {
      available: snapshot.installations.cli.available,
      ...(snapshot.installations.cli.version ? { version: snapshot.installations.cli.version } : {})
    },
    logSources: {
      sqlite: snapshot.capabilities.sqliteLogs,
      text: snapshot.capabilities.textLogs
    }
  };
  const desktop = snapshot.installations.desktop;
  if (desktop) info.desktop = { flavor: desktop.flavor, ...(desktop.version ? { version: desktop.version } : {}) };
  return info;
}
