/**
 * How the sidebar and the profile panel write a Profile (DESIGN.md, Traces → Sidebar, Profile):
 * its process, how it was made, and a function's place in the code.
 */
import type { Profile, ProfileFunction } from "@polaris/protocol";
import { formatDuration } from "../format.ts";

const pad = (n: number) => n.toString().padStart(2, "0");

const clock = (iso: string) => {
  const at = new Date(iso);

  return `${pad(at.getHours())}:${pad(at.getMinutes())}:${pad(at.getSeconds())}`;
};

/** "ledger-api · bun" when the Daemon names the service, else the command it ran. */
export const processLabel = (profile: Profile): string =>
  profile.service === undefined ? profile.command : `${profile.service} · ${profile.runtime}`;

/**
 * A restart in a Turn may be the agent's (the profile tool) or the user's, so it says "by you"
 * only when this window asked for it or no Turn was open; the Daemon doesn't record who.
 */
const ORIGIN: Record<NonNullable<Profile["origin"]>, (byYou: boolean) => string> = {
  restart: (byYou) => (byYou ? "Restarted with profiling by you" : "Restarted with profiling"),
  command: () => "Whole command",
  attach: () => "Attached while it ran",
};

/** How the recording was made, or, from a Daemon that doesn't say, when. */
export const originLabel = (profile: Profile, requestedHere = false): string => {
  if (profile.status === "failed") return "Recording failed";

  const made =
    profile.origin === undefined
      ? null
      : ORIGIN[profile.origin](requestedHere || profile.turn === null);

  if (profile.status === "recording") return made === null ? "Recording…" : `${made} · recording`;

  if (made !== null) return made;

  return profile.turn === null
    ? `Recorded between turns · ${clock(profile.startedAt)}`
    : `Recorded in turn ${profile.turn.number} · ${clock(profile.startedAt)}`;
};

/** The duration lane: the recorded length, or a dash while it can't be known. */
export const lengthLabel = (profile: Profile): string =>
  profile.status === "completed" || profile.durationMs > 0
    ? formatDuration(profile.durationMs)
    : "–";

/** Runtime code: Node's and Bun's built-ins (`node:`, `internal:fs/binding`, older `internal/…`) and wasm. */
export const RUNTIME_FILE = /^(?:(?:node|bun|builtin|native|internal|wasm):|internal\/)/;

/** A relative path that climbs out of the checkout. */
export const ESCAPES_CHECKOUT = /^\.\.(?:[\\/]|$)/;

const FILE_URL = /^file:\/\//;

const DRIVE = /^\/?([A-Za-z]:)[\\/]/;

/** A path with `/` separators and an upper-case drive letter, and `file://` dropped. */
const normalised = (path: string) =>
  path
    .replace(FILE_URL, "")
    .replace(DRIVE, (_, drive: string) => `${drive.toUpperCase()}/`)
    .replaceAll("\\", "/");

/** Windows paths compare case-insensitively, as its file systems do. */
const windowsPath = (path: string) => /^(?:[A-Za-z]:|\/\/)/.test(path);

/** A function's file relative to the checkout when inside it; null for a native frame. */
export const functionPath = (fn: ProfileFunction, checkout: string | null): string | null => {
  if (fn.file === null || fn.file === "") return null;

  if (RUNTIME_FILE.test(fn.file)) return fn.file;
  const plain = normalised(fn.file);

  if (checkout === null || !(plain.startsWith("/") || windowsPath(plain))) return plain;
  const base = normalised(checkout);
  const root = base.endsWith("/") ? base : `${base}/`;
  const fold = windowsPath(root) ? (path: string) => path.toLowerCase() : (path: string) => path;

  return fold(plain).startsWith(fold(root)) ? plain.slice(root.length) : plain;
};

/** Whether the Editor can open it: a file in the checkout, not the runtime's or a dependency's. */
export const opensInEditor = (fn: ProfileFunction, checkout: string | null): boolean => {
  const path = functionPath(fn, checkout);

  return (
    path !== null &&
    !path.startsWith("/") &&
    !windowsPath(path) &&
    !ESCAPES_CHECKOUT.test(path) &&
    !RUNTIME_FILE.test(path) &&
    !path.includes("node_modules/")
  );
};

/** "fx.ts:23", "(native)", "(node:tls)": where a function is, short. */
export const placeLabel = (fn: ProfileFunction, checkout: string | null): string => {
  const path = functionPath(fn, checkout);

  if (path === null) return "(native)";

  if (RUNTIME_FILE.test(path)) return `(${path})`;
  const name = path.slice(path.lastIndexOf("/") + 1);

  return fn.line === null ? name : `${name}:${fn.line}`;
};

/** A function's total time as a share of the recording: "58%", "<1%". */
export const shareLabel = (totalMs: number, recordedMs: number): string => {
  if (recordedMs <= 0) return "–";
  const share = Math.min(1, totalMs / recordedMs) * 100;

  return share > 0 && share < 1 ? "<1%" : `${Math.round(share)}%`;
};
