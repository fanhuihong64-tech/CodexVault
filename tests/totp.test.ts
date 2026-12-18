import { describe, expect, it } from 'vitest';
import { base32Decode, generateTotp, normalizeTotpSecret, parseTotpInput } from '../src/main/vault/totp';

function base32Encode(buffer: Buffer): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = 0;
  let value = 0;
  let output = '';
  for (const byte of buffer) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      output += alphabet[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) output += alphabet[(value << (5 - bits)) & 31];
  return output;
}

const SHA1_SECRET = base32Encode(Buffer.from('12345678901234567890', 'ascii'));
const SHA256_SECRET = base32Encode(Buffer.from('12345678901234567890123456789012', 'ascii'));

describe('totp', () => {
  it('matches RFC 6238 SHA-1 vectors', () => {
    expect(SHA1_SECRET).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    const cases: Array<[number, string]> = [
      [59, '94287082'],
      [1111111109, '07081804'],
      [1111111111, '14050471'],
      [1234567890, '89005924'],
      [2000000000, '69279037'],
      [20000000000, '65353130']
    ];
    for (const [seconds, expected] of cases) {
      const result = generateTotp(SHA1_SECRET, { digits: 8, nowMs: seconds * 1000 });
      expect(result.code).toBe(expected);
      expect(result.code.slice(-6)).toBe(generateTotp(SHA1_SECRET, { nowMs: seconds * 1000 }).code);
    }
  });

  it('matches RFC 6238 SHA-256 vector and reports countdown', () => {
    const result = generateTotp(SHA256_SECRET, { digits: 8, algorithm: 'sha256', nowMs: 59_000 });
    expect(result.code).toBe('46119246');
    expect(result.period).toBe(30);
    expect(result.remainingSeconds).toBe(1);
    expect(generateTotp(SHA1_SECRET, { nowMs: 30_000 }).remainingSeconds).toBe(30);
  });

  it('accepts lowercase, spaced base32 and otpauth URIs', () => {
    const spaced = normalizeTotpSecret('jbsw y3dp ehpk 3pxp');
    expect(spaced).toBe('JBSWY3DPEHPK3PXP');
    expect(base32Decode(spaced).toString('hex')).toBe('48656c6c6f21deadbeef');
    const parsed = parseTotpInput('otpauth://totp/OpenAI:cog%40example.com?secret=jbsw-y3dp-ehpk-3pxp&digits=8&period=60&algorithm=SHA256&issuer=OpenAI');
    expect(parsed.secret).toBe('JBSWY3DPEHPK3PXP');
    expect(parsed.digits).toBe(8);
    expect(parsed.period).toBe(60);
    expect(parsed.algorithm).toBe('sha256');
    expect(parsed.issuer).toBe('OpenAI');
    expect(parsed.label).toBe('OpenAI:cog@example.com');
    const code = generateTotp('otpauth://totp/x?secret=JBSWY3DPEHPK3PXP', { nowMs: 1_000 });
    expect(code.code).toMatch(/^\d{6}$/);
    expect(code.period).toBe(30);
  });

  it('rejects malformed seeds', () => {
    expect(() => normalizeTotpSecret('')).toThrow();
    expect(() => normalizeTotpSecret('not-base32!')).toThrow();
    expect(() => normalizeTotpSecret('ABC')).toThrow();
    expect(() => normalizeTotpSecret('A'.repeat(10))).toThrow();
    expect(() => parseTotpInput('https://example.com/?secret=JBSWY3DPEHPK3PXP')).toThrow();
  });
});
