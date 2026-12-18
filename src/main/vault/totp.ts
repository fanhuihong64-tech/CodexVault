import { createHmac } from 'node:crypto';
import type { TotpAlgorithm } from '../../shared/types';

export interface ParsedTotpInput {
  secret: string;
  digits: number;
  period: number;
  algorithm: TotpAlgorithm;
  issuer?: string;
  label?: string;
}

export interface TotpOptions {
  digits?: number;
  period?: number;
  algorithm?: TotpAlgorithm;
  nowMs?: number;
}

export interface TotpCode {
  code: string;
  remainingSeconds: number;
  period: number;
}

const BASE32_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const ALGORITHMS: TotpAlgorithm[] = ['sha1', 'sha256', 'sha512'];

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  const rounded = Math.round(value);
  if (rounded < min || rounded > max) return fallback;
  return rounded;
}

function parseAlgorithm(value: string | null | undefined): TotpAlgorithm {
  const key = (value ?? 'sha1').toLowerCase().replace(/[^a-z0-9]/g, '');
  if (key === 'sha256') return 'sha256';
  if (key === 'sha512') return 'sha512';
  return 'sha1';
}

export function base32Decode(secret: string): Buffer {
  const clean = secret.toUpperCase().replace(/=+$/, '');
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of clean) {
    const index = BASE32_ALPHABET.indexOf(ch);
    if (index < 0) throw new Error('2FA 密钥包含无效字符。');
    value = (value << 5) | index;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function normalizeBase32(raw: string): string {
  const cleaned = raw.replace(/[\s-]/g, '').toUpperCase().replace(/=+$/, '');
  if (!cleaned) throw new Error('2FA 密钥为空。');
  if (!/^[A-Z2-7]+$/.test(cleaned)) throw new Error('2FA 密钥格式无效，应为 Base32 字符（A–Z、2–7）。');
  const remainder = cleaned.length % 8;
  if (remainder === 1 || remainder === 3 || remainder === 6) throw new Error('2FA 密钥长度无效。');
  if (base32Decode(cleaned).length < 10) throw new Error('2FA 密钥过短。');
  return cleaned;
}

/** Accepts a raw Base32 seed or an otpauth://totp URI. */
export function parseTotpInput(raw: string): ParsedTotpInput {
  const text = (raw ?? '').trim();
  if (!text) throw new Error('2FA 密钥为空。');
  if (/^otpauth:\/\//i.test(text)) {
    let url: URL;
    try {
      url = new URL(text);
    } catch {
      throw new Error('otpauth 链接无效。');
    }
    if (url.hostname.toLowerCase() !== 'totp') throw new Error('仅支持 otpauth://totp 链接。');
    const secret = normalizeBase32(url.searchParams.get('secret') ?? '');
    const digits = clampInt(Number(url.searchParams.get('digits') ?? '6'), 6, 8, 6);
    const period = clampInt(Number(url.searchParams.get('period') ?? '30'), 15, 120, 30);
    const algorithm = parseAlgorithm(url.searchParams.get('algorithm'));
    const label = decodeURIComponent(url.pathname.replace(/^\/+/, '')) || undefined;
    const issuer = url.searchParams.get('issuer') ?? undefined;
    const parsed: ParsedTotpInput = { secret, digits, period, algorithm };
    if (issuer) parsed.issuer = issuer;
    if (label) parsed.label = label;
    return parsed;
  }
  return { secret: normalizeBase32(text), digits: 6, period: 30, algorithm: 'sha1' };
}

export function normalizeTotpSecret(raw: string): string {
  return parseTotpInput(raw).secret;
}

function hotp(key: Buffer, counter: number, digits: number, algorithm: TotpAlgorithm): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac(algorithm, key).update(message).digest();
  const offset = digest[digest.length - 1] & 0x0f;
  const binary =
    ((digest[offset] & 0x7f) << 24) |
    ((digest[offset + 1] & 0xff) << 16) |
    ((digest[offset + 2] & 0xff) << 8) |
    (digest[offset + 3] & 0xff);
  return String(binary % 10 ** digits).padStart(digits, '0');
}

export function generateTotp(secretOrUri: string, options: TotpOptions = {}): TotpCode {
  const parsed = parseTotpInput(secretOrUri);
  const digits = options.digits ?? parsed.digits;
  const period = options.period ?? parsed.period;
  const algorithm = options.algorithm && ALGORITHMS.includes(options.algorithm) ? options.algorithm : parsed.algorithm;
  const nowMs = options.nowMs ?? Date.now();
  const epochSeconds = Math.floor(nowMs / 1000);
  const counter = Math.floor(epochSeconds / period);
  const code = hotp(base32Decode(parsed.secret), counter, digits, algorithm);
  const elapsed = ((epochSeconds % period) + period) % period;
  return { code, remainingSeconds: period - elapsed, period };
}
