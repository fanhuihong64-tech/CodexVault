import { describe, expect, it } from 'vitest';
import { createZip, crc32, readZip } from '../src/main/vault/zip';

function buildStoredZip(name: string, data: Buffer): Buffer {
  const nameBuf = Buffer.from(name, 'utf8');
  const checksum = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt16LE(0x0800, 6);
  local.writeUInt16LE(0, 8);
  local.writeUInt32LE(checksum, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt16LE(0x0800, 8);
  central.writeUInt16LE(0, 10);
  central.writeUInt32LE(checksum, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(nameBuf.length, 28);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(1, 8);
  eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12);
  eocd.writeUInt32LE(local.length + nameBuf.length + data.length, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]);
}

describe('zip archive', () => {
  it('creates an archive that round-trips names and binary data', () => {
    const backup = Buffer.from('{"encrypted":"payload"}', 'utf8');
    const meta = Buffer.from(JSON.stringify({ app: 'CodexVault', version: '1.0.0' }), 'utf8');
    const zip = createZip([
      { name: 'backup.cvault', data: backup },
      { name: 'meta.json', data: meta }
    ], new Date('2026-12-17T16:30:00'));
    expect(zip.subarray(0, 2).toString('utf8')).toBe('PK');
    const entries = readZip(zip);
    expect([...entries.keys()]).toEqual(['backup.cvault', 'meta.json']);
    expect(entries.get('backup.cvault')?.equals(backup)).toBe(true);
    expect(entries.get('meta.json')?.toString('utf8')).toBe(meta.toString('utf8'));
  });

  it('computes standard CRC-32 values', () => {
    expect(crc32(Buffer.from('123456789', 'ascii'))).toBe(0xcbf43926);
    expect(crc32(Buffer.alloc(0))).toBe(0);
  });

  it('rejects unsafe names on write and read, and detects tampering', () => {
    expect(() => createZip([{ name: '../evil.txt', data: Buffer.from('x') }])).toThrow();
    expect(() => createZip([{ name: '/abs.txt', data: Buffer.from('x') }])).toThrow();
    expect(() => createZip([{ name: 'a\\\\b.txt', data: Buffer.from('x') }])).toThrow();
    expect(() => readZip(buildStoredZip('../evil.txt', Buffer.from('x')))).toThrow(/路径/);

    const zip = createZip([{ name: 'backup.cvault', data: Buffer.from('hello world '.repeat(20)) }]);
    const tampered = Buffer.from(zip);
    tampered[tampered.length - 60] ^= 0xff;
    const payloadStart = 30 + Buffer.byteLength('backup.cvault');
    tampered[payloadStart + 2] ^= 0xff;
    expect(() => readZip(tampered)).toThrow();
    expect(() => readZip(Buffer.from('not a zip'))).toThrow();
  });
});
