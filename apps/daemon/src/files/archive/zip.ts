/** ZIP STORE records (APPNOTE 4.3). File CRCs follow the payload so each file is read only once. */
export interface ZipEntry {
  readonly name: string;
  readonly size: number;
  readonly mode: number;
  readonly modified: number;
  offset: number;
  crc: number;
}

const MAX32 = 0xffff_ffff;

const MAX16 = 0xffff;

const UTF8 = 1 << 11;

const DESCRIPTOR = 1 << 3;

// ZIP64 extra fields occur in this order, only for values whose ordinary field is saturated.
const extraFields = (entry: ZipEntry, central: boolean) => {
  const size = central ? entry.size : 0;
  const values = entry.size >= MAX32 ? [size, size] : [];

  if (central && entry.offset >= MAX32) values.push(entry.offset);

  if (values.length === 0) return Buffer.alloc(0);
  const extra = Buffer.alloc(4 + 8 * values.length);
  extra.writeUInt16LE(1, 0);
  extra.writeUInt16LE(values.length * 8, 2);
  values.forEach((value, index) => extra.writeBigUInt64LE(BigInt(value), 4 + index * 8));

  return extra;
};

export const header = (entry: ZipEntry, central: boolean) => {
  const name = Buffer.from(entry.name);
  const extra = extraFields(entry, central);
  const start = central ? 6 : 4;
  const fixed = central ? 46 : 30;
  const record = Buffer.alloc(fixed + name.length + extra.length);
  const version = extra.length ? 45 : 20;
  const directory = entry.name.endsWith("/");
  record.writeUInt32LE(central ? 0x02014b50 : 0x04034b50, 0);
  record.writeUInt16LE(version, start);
  record.writeUInt16LE(UTF8 | (directory ? 0 : DESCRIPTOR), start + 2);
  const date = new Date(entry.modified);
  const year = Math.max(1980, Math.min(date.getFullYear(), 2107));
  record.writeUInt16LE(
    (date.getHours() << 11) | (date.getMinutes() << 5) | (date.getSeconds() >> 1),
    start + 6
  );
  record.writeUInt16LE(
    ((year - 1980) << 9) | ((date.getMonth() + 1) << 5) | date.getDate(),
    start + 8
  );
  record.writeUInt32LE(central ? entry.crc : 0, start + 10);
  // Bit 3 defers sizes to the descriptor. ZIP64 keeps its markers and zeros the extra sizes.
  const size = central || entry.size >= MAX32 ? Math.min(MAX32, entry.size) : 0;
  record.writeUInt32LE(size, start + 14);
  record.writeUInt32LE(size, start + 18);
  record.writeUInt16LE(name.length, start + 22);
  record.writeUInt16LE(extra.length, start + 24);

  if (central) {
    record.writeUInt16LE(0x0300 | version, 4); // Unix permissions, never special bits.
    const mode = (directory ? 0o040000 : 0o100000) | (entry.mode & 0o777);
    record.writeUInt32LE(mode * 65536 + (directory ? 16 : 0), 38);
    record.writeUInt32LE(Math.min(MAX32, entry.offset), 42);
  }

  name.copy(record, fixed);
  extra.copy(record, fixed + name.length);

  return record;
};

export const descriptor = ({ size, crc }: ZipEntry) => {
  const record = Buffer.alloc(size >= MAX32 ? 24 : 16);
  record.writeUInt32LE(0x08074b50, 0);
  record.writeUInt32LE(crc, 4);

  if (size >= MAX32) {
    record.writeBigUInt64LE(BigInt(size), 8);
    record.writeBigUInt64LE(BigInt(size), 16);
  } else {
    record.writeUInt32LE(size, 8);
    record.writeUInt32LE(size, 12);
  }

  return record;
};

/** Central directory end, preceded by the ZIP64 end and locator when needed. */
export const endRecord = (count: number, offset: number, size: number) => {
  const zip64 = count >= MAX16 || offset >= MAX32 || size >= MAX32;
  const start = zip64 ? 76 : 0;
  const record = Buffer.alloc(start + 22);

  if (zip64) {
    record.writeUInt32LE(0x06064b50, 0);
    record.writeBigUInt64LE(44n, 4);
    record.writeUInt16LE(0x032d, 12);
    record.writeUInt16LE(45, 14);
    record.writeBigUInt64LE(BigInt(count), 24);
    record.writeBigUInt64LE(BigInt(count), 32);
    record.writeBigUInt64LE(BigInt(size), 40);
    record.writeBigUInt64LE(BigInt(offset), 48);
    record.writeUInt32LE(0x07064b50, 56);
    record.writeBigUInt64LE(BigInt(offset + size), 64);
    record.writeUInt32LE(1, 72);
  }

  record.writeUInt32LE(0x06054b50, start);
  record.writeUInt16LE(Math.min(count, MAX16), start + 8);
  record.writeUInt16LE(Math.min(count, MAX16), start + 10);
  record.writeUInt32LE(Math.min(size, MAX32), start + 12);
  record.writeUInt32LE(Math.min(offset, MAX32), start + 16);

  return record;
};
