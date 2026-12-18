import { describe, expect, it } from 'vitest';
import { decodeJwtPayload, extractTokenIdentity, parseTimeToIso, tokenExpiryMs, tokenHint } from '../src/main/vault/jwt';
import { describeCredential, maskAccountId, parseAuthJson, parseManualFields } from '../src/main/vault/credential';
import { authJson, makeJwt, tokenBundle } from './helpers';

describe('JWT and token identity', () => {
  it('decodes base64url payloads and extracts OAuth identity claims', () => {
    const bundle = tokenBundle({ email: 'work@example.com', accountId: 'acct-work-001', plan: 'pro' });
    const identity = extractTokenIdentity({ accessToken: bundle.accessToken, idToken: bundle.idToken, accountId: 'explicit-id' });
    expect(identity.email).toBe('work@example.com');
    expect(identity.name).toBe('Lin Yue');
    expect(identity.accountId).toBe('explicit-id');
    expect(identity.planType).toBe('pro');
    expect(identity.userId).toBe('user-abc');
    expect(identity.subscriptionStartAt).toBe('2026-11-08T12:00:00.000Z');
    expect(identity.subscriptionActiveUntil).toBe('2027-01-08T12:00:00.000Z');
    expect(identity.tokenExpiresAt).toBeTruthy();
    expect(decodeJwtPayload(bundle.accessToken)?.email).toBe('work@example.com');
    expect(tokenExpiryMs(bundle.accessToken)).toBeGreaterThan(0);
    expect(tokenHint(bundle.accessToken)).toBe(bundle.accessToken.slice(-4));
  });

  it('returns nulls and undefined fields for opaque or malformed tokens', () => {
    expect(decodeJwtPayload('opaque-token')).toBeNull();
    expect(decodeJwtPayload(undefined)).toBeNull();
    expect(decodeJwtPayload('a.%%%.c')).toBeNull();
    expect(extractTokenIdentity({ accessToken: 'opaque' })).toEqual({});
    expect(tokenExpiryMs('opaque')).toBeNull();
    expect(tokenHint('abcdef')).toBe('cdef');
    expect(parseTimeToIso(1767225600)).toBe('2026-01-01T00:00:00.000Z');
    expect(parseTimeToIso('not-a-date')).toBeUndefined();
  });

  it('falls back to the default organization id when chatgpt_account_id is absent', () => {
    const token = makeJwt({
      email: 'org@example.com',
      organizations: [
        { id: 'org-1', is_default: false },
        { id: 'org-2', is_default: true }
      ]
    });
    const identity = extractTokenIdentity({ accessToken: token });
    expect(identity.accountId).toBe('org-2');
  });

  it('masks account ids without exposing the whole identifier', () => {
    expect(maskAccountId(undefined)).toBe('未提供');
    expect(maskAccountId('abc')).toBe('abc');
    expect(maskAccountId('acct-1111-2222-3333')).toBe('acct…3333');
  });
});

describe('credential parsing', () => {
  it('parses nested Codex auth.json tokens', () => {
    const bundle = tokenBundle();
    const parsed = parseAuthJson(authJson(bundle));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.authMode).toBe('oauth');
    expect(parsed.value.payload.accessToken).toBe(bundle.accessToken);
    expect(parsed.value.payload.refreshToken).toBe(bundle.refreshToken);
    expect(parsed.value.payload.accountId).toBe(bundle.accountId);
    expect(parsed.value.lastRefresh).toBe('2026-12-15T08:00:00Z');
  });

  it('accepts flat token fields and ignores whitespace around tokens', () => {
    const parsed = parseAuthJson(JSON.stringify({ access_token: '  token-1 ', refresh_token: ' r ', account_id: ' a1 ' }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.payload.accessToken).toBe('token-1');
    expect(parsed.value.payload.refreshToken).toBe('r');
    expect(parsed.value.payload.accountId).toBe('a1');
  });

  it('imports API-key-only auth.json as api_key mode', () => {
    const parsed = parseAuthJson(JSON.stringify({ OPENAI_API_KEY: 'sk-test', tokens: null }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.value.authMode).toBe('api_key');
    expect(parsed.value.payload.apiKey).toBe('sk-test');
  });

  it('rejects empty, malformed, oversized and tokenless inputs', () => {
    expect(parseAuthJson('').ok).toBe(false);
    expect(parseAuthJson('{bad json').ok).toBe(false);
    expect(parseAuthJson('[]').ok).toBe(false);
    expect(parseAuthJson(JSON.stringify({ tokens: {} })).ok).toBe(false);
    const huge = JSON.stringify({ tokens: { access_token: 'x'.repeat(1_000_001) } });
    expect(parseAuthJson(huge).ok).toBe(false);
  });

  it('validates manual fields and rejects expired tokens without a refresh token', () => {
    expect(parseManualFields({ accessToken: '' }).ok).toBe(false);
    const expired = makeJwt({ email: 'x@example.com', exp: 1000 });
    const rejected = parseManualFields({ accessToken: expired });
    expect(rejected.ok).toBe(false);
    if (!rejected.ok) expect(rejected.error).toContain('已经过期');
    const accepted = parseManualFields({ accessToken: expired, refreshToken: 'refresh-1', idToken: 'id-1', accountId: 'acct-1' });
    expect(accepted.ok).toBe(true);
    if (accepted.ok) {
      expect(accepted.value.payload.refreshToken).toBe('refresh-1');
      expect(accepted.value.payload.accountId).toBe('acct-1');
    }
  });

  it('describes credentials with sanitized metadata and token hint', () => {
    const bundle = tokenBundle();
    const meta = describeCredential(
      { accessToken: bundle.accessToken, refreshToken: bundle.refreshToken, idToken: bundle.idToken, accountId: bundle.accountId },
      'oauth'
    );
    expect(meta.email).toBe('lin@example.com');
    expect(meta.planType).toBe('plus');
    expect(meta.hasRefreshToken).toBe(true);
    expect(meta.tokenHint).toHaveLength(4);
    expect(JSON.stringify(meta)).not.toContain(bundle.accessToken);
  });
});
