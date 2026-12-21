import { promises as fs } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, join } from 'node:path';
import { assertBackupPassphrase } from './backup';

export interface BackupPassphraseStoreOptions {
  dataDir: string;
  /** Defaults to <dataDir>/backup-passphrase.enc; the cloud service uses cloud/passphrase.enc. */
  filePath?: string;
  encryptText: (plain: string) => string;
  decryptText: (cipher: string) => string;
  now?: () => Date;
}

interface StoredPassphrase {
  version: 1;
  passphrase: string;
  updatedAt: string;
}

/**
 * Local, system-encrypted memory of the last backup passphrase that worked on this device.
 * Kept separate from cloud/lanzou.enc so disconnecting Lanzou never forces the user to re-enter
 * the backup password on the next restore. Plaintext is never written to disk.
 */
export class BackupPassphraseStore {
  private readonly filePath: string;
  private readonly encryptText: (plain: string) => string;
  private readonly decryptText: (cipher: string) => string;
  private readonly now: () => Date;

  constructor(options: BackupPassphraseStoreOptions) {
    this.filePath = options.filePath ?? join(options.dataDir, 'backup-passphrase.enc');
    this.encryptText = options.encryptText;
    this.decryptText = options.decryptText;
    this.now = options.now ?? (() => new Date());
  }

  getFilePath(): string {
    return this.filePath;
  }

  async get(): Promise<string | undefined> {
    try {
      const cipher = (await fs.readFile(this.filePath, 'utf8')).trim();
      if (!cipher) return undefined;
      const parsed = JSON.parse(this.decryptText(cipher)) as Partial<StoredPassphrase>;
      if (typeof parsed.passphrase !== 'string') return undefined;
      try {
        assertBackupPassphrase(parsed.passphrase);
      } catch {
        return undefined;
      }
      return parsed.passphrase;
    } catch {
      return undefined;
    }
  }

  async save(passphrase: string): Promise<void> {
    assertBackupPassphrase(passphrase);
    const payload: StoredPassphrase = {
      version: 1,
      passphrase,
      updatedAt: this.now().toISOString()
    };
    const cipher = this.encryptText(JSON.stringify(payload));
    await fs.mkdir(dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.' + process.pid + '.' + randomUUID() + '.tmp';
    await fs.writeFile(tmp, cipher, { encoding: 'utf8', mode: 0o600 });
    for (let attempt = 0; attempt < 6; attempt += 1) {
      try {
        await fs.rename(tmp, this.filePath);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== 'EPERM' && code !== 'EACCES' && code !== 'EBUSY') {
          await fs.rm(tmp, { force: true }).catch(() => undefined);
          throw err;
        }
        if (attempt === 5) {
          await fs.rm(this.filePath, { force: true }).catch(() => undefined);
          await fs.rename(tmp, this.filePath);
          return;
        }
        await new Promise((resolve) => setTimeout(resolve, 60 * (attempt + 1)));
      }
    }
  }

  async clear(): Promise<void> {
    await fs.rm(this.filePath, { force: true }).catch(() => undefined);
  }
}
