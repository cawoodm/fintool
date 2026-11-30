import { describe, it, expect, beforeEach } from 'vitest';
import { crc32, makeZip } from '../js/zip.js';
import { backupName, collectBackupFiles } from '../js/backup.js';
import { setItem } from '../js/storage.js';

describe('zip', () => {
  it('crc32 matches the standard check value', () => {
    expect(crc32(new TextEncoder().encode('123456789'))).toBe(0xcbf43926);
  });

  it('writes a valid stored ZIP: headers, names, contents, directory', () => {
    const bytes = makeZip([{ name: 'a.csv', text: 'x,y\n1,2\n' }, { name: 'ü.csv', text: 'ä' }], new Date(2026, 10, 30, 10, 15));
    const dv = new DataView(bytes.buffer);
    expect(dv.getUint32(0, true)).toBe(0x04034b50); // first local header
    const eocd = bytes.length - 22;
    expect(dv.getUint32(eocd, true)).toBe(0x06054b50);
    expect(dv.getUint16(eocd + 10, true)).toBe(2); // two entries
    const cdOffset = dv.getUint32(eocd + 16, true);
    expect(dv.getUint32(cdOffset, true)).toBe(0x02014b50);
    const text = new TextDecoder().decode(bytes);
    expect(text).toContain('a.csv');
    expect(text).toContain('x,y\n1,2\n');
    expect(text).toContain('ü.csv');
  });
});

describe('backup', () => {
  beforeEach(() => localStorage.clear());

  it('collects the data files that exist (no categories — they are calculated)', () => {
    setItem('payments.csv', 'P');
    setItem('income.csv', 'I');
    setItem('categories.csv', 'old');
    expect(collectBackupFiles().map(f => f.name)).toEqual(['payments.csv', 'income.csv']);
  });

  it('names backups by date and time', () => {
    expect(backupName(new Date(2026, 10, 30, 9, 5))).toBe('fintool-backup-2026-11-30-0905.zip');
  });
});
