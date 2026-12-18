export class VaultCryptoError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'VaultCryptoError';
  }
}

export interface CryptoProvider {
  readonly label: string;
  isAvailable(): boolean;
  encrypt(plain: string): string;
  decrypt(cipher: string): string;
}
