import type { CodexVaultApi } from '../shared/types';

declare global {
  interface Window {
    codexvault: CodexVaultApi;
  }
}

export {};
