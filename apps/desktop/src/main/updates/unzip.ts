/** Unpacks a macOS Update from its open descriptor, counting every byte it writes (docs/adr/0116). */
import { mkdir, open, symlink, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { createInflateRaw } from "node:zlib";

const END_BYTES = 22;

const LISTED_BYTES = 46;

const LOCAL_BYTES = 30;

/** A zip's end record sits before a comment of at most this many bytes. */
const MAX_COMMENT_BYTES = 0xffff;

/** Polaris lists a few hundred entries; a listing past this is not one of ours. */
const MAX_LISTING_BYTES = 16 * 1024 ** 2;

/** macOS's longest path. */
const MAX_PATH_BYTES = 1024;

/** What the smallest file or folder is charged, so many tiny ones count too. */
const DISK_BLOCK = 4096;

/** Read, and unpacked, at a time. */
const READ_BYTES = 256 * 1024;

const STORED = 0;

const DEFLATED = 8;

const ENCRYPTED = 1;

/** The entry's checksum and sizes follow its data, as ditto writes them for deflated files. */
const DESCRIBED = 8;

const DESCRIPTOR_BYTES = 16;

type Kind = "file" | "folder" | "link";

interface Entry {
  readonly path: string;
  readonly name: Uint8Array;
  readonly flags: number;
  readonly method: number;
  /** The checksum, packed size and unpacked size as the zip writes them, for comparing copies. */
  readonly sums: Buffer;
  readonly kind: Kind;
  readonly executable: boolean;
  readonly packed: number;
  /** The unpacked size the zip lists; writing stops as soon as an entry passes it. */
  readonly size: number;
  /** Where its local header starts. */
  readonly at: number;
}

const refuse = (reason: string): never => {
  throw new Error(`the Update's zip ${reason}`);
};

const readAt = async (file: FileHandle, at: number, length: number) => {
  const bytes = Buffer.alloc(length);
  let read = 0;

  while (read < length) {
    const { bytesRead } = await file.read(bytes, read, length - read, at + read);

    if (bytesRead === 0) refuse("is cut short");
    read += bytesRead;
  }

  return bytes;
};

/** The listing's place, from the end record that closes the file. */
const findListing = async (file: FileHandle, bytes: number) => {
  const length = Math.min(bytes, END_BYTES + MAX_COMMENT_BYTES);
  const tail = await readAt(file, bytes - length, length);

  for (let at = length - END_BYTES; at >= 0; at--) {
    const closes = at + END_BYTES + tail.readUInt16LE(at + 20) === length;

    if (!closes || tail.readUInt32LE(at) !== 0x06054b50) continue;
    const listing = { size: tail.readUInt32LE(at + 12), at: tail.readUInt32LE(at + 16) };

    if (listing.at + listing.size !== bytes - length + at) refuse("has bytes it does not list");

    return { ...listing, count: tail.readUInt16LE(at + 10) };
  }

  return refuse("has no end record");
};

const utf8 = new TextDecoder("utf-8", { fatal: true });

/** A relative path that stays inside the folder, without a folder's trailing slash. */
const insidePath = (name: Uint8Array) => {
  const path = utf8.decode(name).replace(/\/$/, "");
  const parts = path.split("/");

  return name.length > MAX_PATH_BYTES ||
    path.includes("\0") ||
    parts.some((part) => part === "" || part === "." || part === "..")
    ? refuse("holds a path outside its folder")
    : path;
};

const KINDS = new Map<number, Kind>([
  [0, "file"],
  [0o100000, "file"],
  [0o040000, "folder"],
  [0o120000, "link"],
]);

const kindOf = (mode: number, name: Uint8Array): Kind =>
  name.at(-1) === 0x2f
    ? "folder"
    : (KINDS.get(mode & 0o170000) ?? refuse("holds something that is not a file"));

const entryAt = (listing: Buffer, at: number) => {
  if (at + LISTED_BYTES > listing.length || listing.readUInt32LE(at) !== 0x02014b50)
    refuse("has a damaged listing");
  const nameEnd = at + LISTED_BYTES + listing.readUInt16LE(at + 28);
  const method = listing.readUInt16LE(at + 10);
  const flags = listing.readUInt16LE(at + 8);
  const mode = listing.readUInt32LE(at + 38) >>> 16;
  const name = listing.subarray(at + LISTED_BYTES, nameEnd);

  if ((flags & ENCRYPTED) !== 0) refuse("is encrypted");

  if (method !== STORED && method !== DEFLATED) refuse("uses an unknown compression");

  const entry: Entry = {
    path: insidePath(name),
    name,
    flags,
    method,
    sums: listing.subarray(at + 16, at + 28),
    kind: kindOf(mode, name),
    executable: (mode & 0o111) !== 0,
    packed: listing.readUInt32LE(at + 20),
    size: listing.readUInt32LE(at + 24),
    at: listing.readUInt32LE(at + 42),
  };

  return { entry, next: nameEnd + listing.readUInt16LE(at + 30) + listing.readUInt16LE(at + 32) };
};

/** Whether the sizes after an entry's data, in the form ditto writes, repeat the listed ones. */
const describedAt = async (file: FileHandle, at: number, entry: Entry) => {
  const descriptor = await readAt(file, at, DESCRIPTOR_BYTES);

  return descriptor.readUInt32LE(0) === 0x08074b50 && descriptor.subarray(4).equals(entry.sums);
};

/** Holds an entry's own header to the listing, and gives where its data starts and the entry ends. */
const placeOf = async (file: FileHandle, entry: Entry) => {
  const header = await readAt(file, entry.at, LOCAL_BYTES);

  if (header.readUInt32LE(0) !== 0x04034b50) refuse("has a damaged entry");
  const nameBytes = header.readUInt16LE(26);
  const name = await readAt(file, entry.at + LOCAL_BYTES, nameBytes);
  const sums = header.subarray(14, 26);
  const described = (entry.flags & DESCRIBED) !== 0;

  const same =
    header.readUInt16LE(6) === entry.flags &&
    header.readUInt16LE(8) === entry.method &&
    name.equals(entry.name) &&
    (sums.equals(entry.sums) || (described && sums.every((byte) => byte === 0)));

  // Stored data with its size only after it has no end a reader going through the file could find.
  if (!same || (described && entry.method === STORED))
    refuse("holds an entry that differs from its listing");
  const data = entry.at + LOCAL_BYTES + nameBytes + header.readUInt16LE(28);
  const end = data + entry.packed;

  if (described && !(await describedAt(file, end, entry)))
    refuse("holds an entry that differs from its listing");

  return { data, end: described ? end + DESCRIPTOR_BYTES : end };
};

/**
 * Where each entry's data starts. Squirrel's ditto unpacks what it meets going through the file,
 * not what is listed, so the entries must fill it from its first byte to the listing (ADR 0116).
 */
const placeEntries = async (
  file: FileHandle,
  entries: ReadonlyArray<Entry>,
  listingAt: number,
  signal: AbortSignal
) => {
  const places = new Map<Entry, number>();
  let at = 0;

  for (const entry of entries.toSorted((a, b) => a.at - b.at)) {
    signal.throwIfAborted();

    if (entry.at !== at) refuse("has bytes it does not list");
    const { data, end } = await placeOf(file, entry);

    places.set(entry, data);
    at = end;
  }

  return at === listingAt ? places : refuse("has bytes it does not list");
};

/** Every entry the zip lists. A zip64 one is refused: its placeholder sizes fit no real file. */
const listEntries = async (file: FileHandle, bytes: number) => {
  const { count, size, at } = await findListing(file, bytes);

  if (size > MAX_LISTING_BYTES) refuse("lists too much");
  const listing = await readAt(file, at, size);
  const entries: Array<Entry> = [];
  let offset = 0;

  while (entries.length < count) {
    const { entry, next } = entryAt(listing, offset);

    entries.push(entry);
    offset = next;
  }

  if (offset !== size) refuse("has bytes it does not list");

  return { entries, listingAt: at };
};

/**
 * The `._name` files beside a listed `name`: ditto packs extended attributes that way, and as
 * a file of its own one would break the app's seal. Any other `._name` is left for codesign to see.
 */
const attributesIn = (entries: ReadonlyArray<Entry>) => {
  const paths = new Set(entries.map((entry) => entry.path));

  return new Set(
    entries.filter(({ path, kind }) => {
      const described = path.replace(/(^|\/)\._([^/]+)$/, "$1$2");

      return kind === "file" && described !== path && paths.has(described);
    })
  );
};

/** Every folder the entries need, parents first. */
const foldersOf = (entries: ReadonlyArray<Entry>) => {
  const folders = new Set<string>();

  for (const { path, kind } of entries) {
    const parts = path.split("/");
    const depth = kind === "folder" ? parts.length : parts.length - 1;

    for (let i = 1; i <= depth; i++) folders.add(parts.slice(0, i).join("/"));
  }

  return folders;
};

/**
 * Starts a file system call past Electron's asar layer, which would take `app.asar` for a folder.
 * That layer looks at the path before its first await, so nothing else runs meanwhile.
 */
const pastAsar = <A>(call: () => Promise<A>): Promise<A> => {
  const asar = process.noAsar;

  process.noAsar = true;

  try {
    return call();
  } finally {
    process.noAsar = asar;
  }
};

interface Zip {
  readonly file: FileHandle;
  /** Where each entry's data starts. */
  readonly places: ReadonlyMap<Entry, number>;
}

/** The entry's packed bytes, read by position from the descriptor. */
async function* packedBytes({ file, places }: Zip, entry: Entry, signal: AbortSignal) {
  let at = places.get(entry) ?? refuse("has a damaged entry");
  const end = at + entry.packed;

  while (at < end) {
    signal.throwIfAborted();
    const chunk = await readAt(file, at, Math.min(READ_BYTES, end - at));

    at += chunk.length;
    yield chunk;
  }
}

/** Unpacks one entry into `write`. A chunk that would pass the listed size is never written. */
const unpackEntry = async (
  zip: Zip,
  entry: Entry,
  write: (chunk: Uint8Array) => Promise<void>,
  signal: AbortSignal
) => {
  let written = 0;

  const sink = async (chunks: AsyncIterable<Uint8Array>) => {
    for await (const chunk of chunks) {
      written += chunk.byteLength;

      if (written > entry.size) refuse("unpacks to more than it lists");
      await write(chunk);
    }
  };

  const packed = packedBytes(zip, entry, signal);

  if (entry.method === DEFLATED) {
    const inflate = createInflateRaw({ chunkSize: READ_BYTES });

    await pipeline(packed, inflate, sink, { signal });

    // Past the end of its deflated data, ditto would take what follows for another entry.
    if (inflate.bytesWritten !== entry.packed) refuse("has bytes it does not list");
  } else await pipeline(packed, sink, { signal });

  if (written !== entry.size) refuse("unpacks to less than it lists");
};

const writeFileEntry = async (zip: Zip, entry: Entry, into: string, signal: AbortSignal) => {
  // `wx`: a second entry of the same name is refused, whatever its case.
  const out = await pastAsar(() =>
    open(join(into, entry.path), "wx", entry.executable ? 0o755 : 0o644)
  );

  try {
    await unpackEntry(zip, entry, (chunk) => out.appendFile(chunk), signal);
  } finally {
    await out.close();
  }
};

const writeLink = async (zip: Zip, entry: Entry, into: string, signal: AbortSignal) => {
  if (entry.size > MAX_PATH_BYTES) refuse("holds a link with an endless target");
  const target: Array<Uint8Array> = [];

  const keep = async (chunk: Uint8Array) => {
    target.push(chunk);
  };

  await unpackEntry(zip, entry, keep, signal);
  await pastAsar(() => symlink(utf8.decode(Buffer.concat(target)), join(into, entry.path)));
};

export interface UnzipInput {
  readonly file: FileHandle;
  /** An empty folder. */
  readonly into: string;
  /** The most disk the unpacked zip may take. */
  readonly limit: number;
  readonly signal: AbortSignal;
}

/**
 * Unpacks the zip or throws. The file must hold exactly what it lists, and the listing must fit
 * `limit` before anything is written. No entry may pass its listed size, so a listing that lies
 * never takes more disk than it states.
 */
export const unzip = async ({ file, into, limit, signal }: UnzipInput) => {
  const { entries, listingAt } = await listEntries(file, (await file.stat()).size);
  const attributes = attributesIn(entries);
  const folders = foldersOf(entries);

  const disk = entries.reduce(
    (sum, entry) => sum + Math.max(1, Math.ceil(entry.size / DISK_BLOCK)) * DISK_BLOCK,
    folders.size * DISK_BLOCK
  );

  if (disk > limit) refuse("unpacks to more than the limit");

  const zip: Zip = { file, places: await placeEntries(file, entries, listingAt, signal) };

  for (const folder of folders) {
    signal.throwIfAborted();
    await pastAsar(() => mkdir(join(into, folder), { recursive: true }));
  }

  for (const entry of entries)
    // Not written, but held to its listed size: Squirrel unpacks this same zip with ditto.
    if (attributes.has(entry) || entry.kind === "folder")
      await unpackEntry(zip, entry, () => Promise.resolve(), signal);
    else if (entry.kind === "file") await writeFileEntry(zip, entry, into, signal);

  // Links come last, so nothing is ever written through one.
  for (const entry of entries) if (entry.kind === "link") await writeLink(zip, entry, into, signal);
};
