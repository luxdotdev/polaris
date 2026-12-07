import { dlopen } from "bun:ffi";
import { randomBytes } from "node:crypto";
import { libcPath } from "../../platform/index.ts";
import { processStatus } from "../processTable.ts";

export const OWNER_ENV = "POLARIS_ACP_OWNER";

export const newOwner = () => randomBytes(16).toString("hex");

const PROC_UID_ONLY = 4;

const CTL_KERN = 1;

const KERN_ARGMAX = 8;

const KERN_PROCARGS2 = 49;

const open = () =>
  dlopen(libcPath(), {
    proc_listpids: { args: ["u32", "u32", "ptr", "i32"], returns: "i32" },
    sysctl: { args: ["ptr", "u32", "ptr", "ptr", "ptr", "u64"], returns: "i32" },
  });

let library: ReturnType<typeof open> | undefined;

const darwin = () => (library ??= open()).symbols;

const userPids = (uid: number) => {
  const list = darwin().proc_listpids;
  const size = list(PROC_UID_ONLY, uid, null, 0);
  const pids = new Int32Array(Math.ceil(Math.max(0, size) / 4) + 64);
  const bytes = list(PROC_UID_ONLY, uid, pids, pids.byteLength);

  return pids.subarray(0, Math.floor(Math.max(0, bytes) / 4));
};

/** KERN_PROCARGS2: argc, executable path, alignment NULs, exactly argc argv entries, then env. */
export const hasOwner = (args: Buffer, marker: Buffer): boolean => {
  if (args.length < 4) return false;
  const argc = args.readInt32LE();
  const executableEnd = args.indexOf(0, 4);

  if (argc <= 0 || argc > args.length || executableEnd < 0) return false;
  let offset = executableEnd + 1;

  while (offset < args.length && args[offset] === 0) offset++;

  for (let i = 0; i < argc; i++) {
    const end = args.indexOf(0, offset);

    if (end < 0) return false;
    offset = end + 1;
  }

  while (offset < args.length && args[offset] !== 0) {
    const end = args.indexOf(0, offset);

    if (end < 0) return false;

    if (end - offset === marker.length && marker.compare(args, offset, end) === 0) return true;
    offset = end + 1;
  }

  return false;
};

const argBuffer = (): Buffer => {
  const max = new Uint32Array(1);
  const length = new BigUint64Array([4n]);
  const mib = new Int32Array([CTL_KERN, KERN_ARGMAX]);

  if (darwin().sysctl(mib, mib.length, max, length, null, 0n) !== 0 || !max[0])
    throw new Error("Could not read the macOS process argument size");

  return Buffer.alloc(max[0]);
};

/** Reads same-user arguments only at teardown; nothing besides matched process identities is retained. */
export const ownedProcesses = (owner: string): ReadonlyArray<readonly [number, string]> => {
  const uid = process.getuid?.();

  if (uid === undefined) return [];
  const args = argBuffer();
  const marker = Buffer.from(`${OWNER_ENV}=${owner}`);
  const mib = new Int32Array([CTL_KERN, KERN_PROCARGS2, 0]);
  const length = new BigUint64Array(1);
  const owned: Array<readonly [number, string]> = [];

  try {
    for (const pid of userPids(uid)) {
      if (pid <= 1 || pid === process.pid) continue;
      const status = processStatus(pid);

      if (status === undefined || status.dead) continue;
      mib[2] = pid;
      length[0] = BigInt(args.byteLength);

      if (darwin().sysctl(mib, mib.length, args, length, null, 0n) !== 0) continue;

      if (!hasOwner(args.subarray(0, Number(length[0])), marker)) continue;

      if (processStatus(pid)?.started === status.started) owned.push([pid, status.started]);
    }
  } finally {
    args.fill(0);
  }

  return owned;
};
