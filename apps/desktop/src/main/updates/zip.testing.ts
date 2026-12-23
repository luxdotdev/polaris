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
  /** Writes the sums after the data and zeros before it, as ditto does. */
  readonly described?: boolean;
  /** What the entry's own header says instead, when it differs from the listing. */
  readonly local?: { readonly name?: string; readonly method?: number; readonly size?: number };
  /** Packed bytes counted as the entry's own but past the end of its data. */
  readonly trailing?: Uint8Array;
  /** Leaves the entry out of the listing. */
  readonly unlisted?: boolean;
}

export const LINK = 0o120777;

export const FOLDER = 0o040755;

const u16 = (value: number) => [value & 0xff, value >>> 8];

const u32 = (value: number) => [...u16(value & 0xffff), ...u16(value >>> 16)];

const headOf = (flags: number, method: number, sums: ReadonlyArray<number>, name: number) => [
  ...u16(flags),
  ...u16(method),
  ...u32(0),
  ...sums,
  ...u16(name),
];

const packedOf = (entry: ZipEntry) => {
  const plain = Buffer.from(entry.data);

  return Buffer.concat([
    entry.deflate === true ? deflateRawSync(plain) : plain,
    entry.trailing ?? new Uint8Array(),
  ]);
};

/** One entry as it stands in the file, and as the listing repeats it when it starts at `at`. */
const written = (entry: ZipEntry, at: number) => {
  const name = Buffer.from(entry.name);
  const localName = Buffer.from(entry.local?.name ?? entry.name);
  const plain = Buffer.from(entry.data);
  const data = packedOf(entry);
  const checked = [...u32(crc32(plain)), ...u32(data.length)];
  const size = entry.states ?? plain.length;
  const sums = [...checked, ...u32(size)];
  const flags = entry.described === true ? 8 : 0;
  const method = entry.deflate === true ? 8 : 0;

  const localSums =
    entry.described === true
      ? Array.from(sums, () => 0)
      : [...checked, ...u32(entry.local?.size ?? size)];

  const localHead = headOf(flags, entry.local?.method ?? method, localSums, localName.length);
  const mode = (entry.mode ?? 0o100644) * 0x10000;

  return {
    file: Buffer.concat([
      Uint8Array.from([0x50, 0x4b, 3, 4, ...u16(20), ...localHead, ...u16(0)]),
      localName,
      data,
      Uint8Array.from(entry.described === true ? [0x50, 0x4b, 7, 8, ...sums] : []),
    ]),
    listed: Buffer.concat([
      Uint8Array.from([0x50, 0x4b, 1, 2, ...u16(0x031e), ...u16(20)]),
      Uint8Array.from([...headOf(flags, method, sums, name.length), ...u32(0)]),
      Uint8Array.from([...u32(0), ...u32(mode), ...u32(at)]),
      name,
    ]),
  };
};

/** `counts` is how many entries the end record states, when it lies. */
export const zipOf = (entries: ReadonlyArray<ZipEntry>, counts?: number): Uint8Array => {
  const local: Array<Uint8Array> = [];
  const central: Array<Uint8Array> = [];
  let at = 0;

  for (const entry of entries) {
    const { file, listed } = written(entry, at);

    if (entry.unlisted !== true) central.push(listed);
    local.push(file);
    at += file.length;
  }

  const listing = Buffer.concat(central);
  const count = u16(counts ?? central.length);
  const end = [0x50, 0x4b, 5, 6, ...u32(0), ...count, ...count, ...u32(listing.length), ...u32(at)];

  return Buffer.concat([...local, listing, Uint8Array.from([...end, ...u16(0)])]);
};
