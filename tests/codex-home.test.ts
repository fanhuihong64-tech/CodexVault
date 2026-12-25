import { describe, expect, it } from 'vitest';
import { serializeCodexAuth } from '../src/main/vault/codex-home';

describe('codex auth.json serialization', () => {
  it('keeps the classic shape when no base document is provided', () => {
    const raw = serializeCodexAuth(
      { accessToken: 'at', refreshToken: 'rt', idToken: 'it', accountId: 'acc' },
      undefined,
      '2026-12-24T00:00:00.000Z'
    );
    expect(JSON.parse(raw)).toEqual({
      OPENAI_API_KEY: null,
      tokens: { id_token: 'it', access_token: 'at', refresh_token: 'rt', account_id: 'acc' },
      last_refresh: '2026-12-24T00:00:00.000Z'
    });
  });

  it('preserves fields the installed Codex added (auth_mode and newer keys)', () => {
    const base = {
      auth_mode: 'chatgpt',
      OPENAI_API_KEY: null,
      tokens: { access_token: 'old', refresh_token: 'old-rt', account_id: 'old-acc' },
      last_refresh: '2026-12-15T01:20:29.000Z',
      future_field: { keep: true }
    };
    const raw = serializeCodexAuth(
      { accessToken: 'new-at', refreshToken: 'new-rt', accountId: 'new-acc' },
      undefined,
      '2026-12-24T00:00:00.000Z',
      base
    );
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    expect(parsed.auth_mode).toBe('chatgpt');
    expect(parsed.future_field).toEqual({ keep: true });
    expect(parsed.tokens).toEqual({ access_token: 'new-at', refresh_token: 'new-rt', account_id: 'new-acc' });
    expect(parsed.last_refresh).toBe('2026-12-24T00:00:00.000Z');
    expect(parsed.OPENAI_API_KEY).toBeNull();
  });
});
