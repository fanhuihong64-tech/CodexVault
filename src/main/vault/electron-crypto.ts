import { safeStorage } from 'electron';
import { VaultCryptoError, type CryptoProvider } from './crypto-types';

export { VaultCryptoError, type CryptoProvider } from './crypto-types';

export function createElectronCrypto(): CryptoProvider {
  const label =
    process.platform === 'win32'
      ? 'Windows DPAPI（safeStorage）'
      : process.platform === 'darwin'
        ? 'macOS 钥匙串（safeStorage）'
        : 'Chromium safeStorage';

  return {
    label,
    isAvailable(): boolean {
      try {
        return safeStorage.isEncryptionAvailable();
      } catch {
        return false;
      }
    },
    encrypt(plain: string): string {
      if (!safeStorage.isEncryptionAvailable()) {
        throw new VaultCryptoError('系统安全存储当前不可用，无法加密保存凭证。');
      }
      return safeStorage.encryptString(plain).toString('base64');
    },
    decrypt(cipher: string): string {
      try {
        return safeStorage.decryptString(Buffer.from(cipher, 'base64'));
      } catch {
        throw new VaultCryptoError('无法解密本机凭证。系统密钥环境可能已变化，请重新添加该账户。');
      }
    }
  };
}
