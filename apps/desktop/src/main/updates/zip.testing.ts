/** Zips written by hand, so their entries and listings can be hostile. */
import { crc32, deflateRawSync } from "node:zlib";

export interface ZipEntry {
  readonly name: string;
  readonly data: string | Uint8Array;
  /** The Unix mode, file type included; a plain 0644 file unless given. */
  readonly mode?: number;
  readonly deflate?: boolean;
  /** The unpacked size the zip states, when it lies. */
  readonly states?: number;
}

export const LINK = 0o120777;

export const FOLDER = 0o040755;

const u16 = (value: number) => [value & 0xff, value >>> 8];

const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)];

export const zipOf = (entries: ReadonlyArray<ZipEntry>): Uint8Array => {
  const local: Array<Uint8Array> = [];
  const central: Array<Uint8Array> = [];
  let at = 0;

  for (const entry of entries) {
    const name = Buffer.from(entry.name);
    const plain = Buffer.from(entry.data);
    const data = entry.deflate === true ? deflateRawSync(plain) : plain;
    const sizes = [...u32(crc32(plain)), ...u32(data.length), ...u32(entry.states ?? plain.length)];
    const method = entry.deflate === true ? 8 : 0;
    const head = [...u16(0), ...u16(method), ...u32(0), ...sizes, ...u16(name.length)];
    const mode = (entry.mode ?? 0o100644) * 0x10000;
    const header = Uint8Array.from([0x50, 0x4b, 3, 4, ...u16(20), ...head, ...u16(0)]);

    central.push(
      Uint8Array.from([0x50, 0x4b, 1, 2, ...u16(0x031e), ...u16(20), ...head, ...u32(0)]),
      Uint8Array.from([...u32(0), ...u32(mode), ...u32(at)]),
      name
    );
    local.push(header, name, data);
    at += header.length + name.length + data.length;
  }

  const listing = Buffer.concat(central);
  const count = u16(entries.length);
  const end = [0x50, 0x4b, 5, 6, ...u32(0), ...count, ...count, ...u32(listing.length), ...u32(at)];

  return Buffer.concat([...local, listing, Uint8Array.from([...end, ...u16(0)])]);
};
