import { promises as fs } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { CloudService } from '../src/main/vault/cloud-service';
import { BackupPassphraseStore } from '../src/main/vault/passphrase-store';
import { VaultStore } from '../src/main/vault/store';
import { FakeCrypto, makeTempDir, NOW_MS, removeDir } from './helpers';

const dirs: string[] = [];
afterEach(async () => {
  await Promise.all(dirs.splice(0).map(removeDir));
});

describe('saved backup passphrase', () => {
  it('stores the passphrase encrypted, validates it and clears it on demand', async () => {
    const dir = await makeTempDir('codexvault-passphrase-');
    dirs.push(dir);
    const store = new BackupPassphraseStore({
      dataDir: dir,
      encryptText: (plain) => Buffer.from('ENC:' + plain, 'utf8').toString('base64'),
      decryptText: (cipher) => Buffer.from(cipher, 'base64').toString('utf8').replace(/^ENC:/, '')
    });
    expect(await store.get()).toBeUndefined();
    await store.save('cloud-pass-2026');
    expect(await store.get()).toBe('cloud-pass-2026');
    const raw = await fs.readFile(join(dir, 'backup-passphrase.enc'), 'utf8');
    expect(raw).not.toContain('cloud-pass-2026');
    await expect(store.save('short')).rejects.toThrow();
    await store.clear();
    expect(await store.get()).toBeUndefined();
  });

  it('returns undefined for corrupt or undecryptable files', async () => {
    const dir = await makeTempDir('codexvault-passphrase-');
    dirs.push(dir);
    await fs.writeFile(join(dir, 'backup-passphrase.enc'), 'garbage', 'utf8');
    const store = new BackupPassphraseStore({
      dataDir: dir,
      encryptText: (plain) => plain,
      decryptText: () => {
        throw new Error('bad');
      }
    });
    expect(await store.get()).toBeUndefined();
  });

  it('keeps the saved passphrase after disconnecting Lanzou and reports hasPassphrase', async () => {
    const dir = await makeTempDir('codexvault-cloud-');
    dirs.push(dir);
    const crypto = new FakeCrypto();
    const vault = new VaultStore({ filePath: join(dir, 'vault.json'), crypto, now: () => new Date(NOW_MS) });
    await vault.load();
    const cloud = new CloudService({
      store: vault,
      service: {} as never,
      controller: {} as never,
      dataDir: dir,
      appVersion: '1.3.0',
      now: () => new Date(NOW_MS)
    });
    expect((await cloud.getStatus()).hasPassphrase).toBe(false);
    await cloud.rememberPassphrase('cloud-pass-2026');
    let status = await cloud.getStatus();
    expect(status.connected).toBe(false);
    expect(status.hasPassphrase).toBe(true);
    expect(await cloud.getSavedPassphrase()).toBe('cloud-pass-2026');

    // A connected config that predates the separate passphrase store still reports hasPassphrase.
    await fs.mkdir(join(dir, 'cloud'), { recursive: true });
    await fs.writeFile(
      join(dir, 'cloud', 'lanzou.enc'),
      vault.encryptText(
        JSON.stringify({
          username: 'vaultdemo',
          displayName: 'Vault Demo',
          cookies: [
            { name: 'ylogin', value: '1', domain: '.woozooo.com', path: '/' },
            { name: 'phpdisk_info', value: 'abc', domain: '.woozooo.com', path: '/' }
          ],
          folderName: 'CodexVault'
        })
      ),
      'utf8'
    );
    status = await cloud.getStatus();
    expect(status.connected).toBe(true);
    expect(status.hasPassphrase).toBe(true);

    const afterDisconnect = await cloud.disconnect();
    expect(afterDisconnect.connected).toBe(false);
    expect(afterDisconnect.hasPassphrase).toBe(true);
    expect(await cloud.getSavedPassphrase()).toBe('cloud-pass-2026');
    const raw = await fs.readFile(join(dir, 'cloud', 'passphrase.enc'), 'utf8');
    expect(raw).not.toContain('cloud-pass-2026');
  });
});
