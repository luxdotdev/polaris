/** Dates, ages and key fingerprints as Account Settings words them. */

export interface Clock {
  readonly now: Date;
  /** IANA zone; the browser's own when absent. */
  readonly timeZone?: string;
}

const dayKey = (date: Date, clock: Clock) =>
  new Intl.DateTimeFormat("en-CA", { timeZone: clock.timeZone, dateStyle: "short" }).format(date);

const yearOf = (date: Date, clock: Clock) =>
  new Intl.DateTimeFormat("en-US", { timeZone: clock.timeZone, year: "numeric" }).format(date);

/** "today 09:41", "Oct 3", or "Oct 3, 2025" outside this year. */
export const dayOf = (iso: string, clock: Clock) => {
  const date = new Date(iso);

  if (dayKey(date, clock) === dayKey(clock.now, clock)) {
    const time = new Intl.DateTimeFormat("en-GB", {
      timeZone: clock.timeZone,
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);

    return `today ${time}`;
  }

  const sameYear = yearOf(date, clock) === yearOf(clock.now, clock);

  const options: Intl.DateTimeFormatOptions = {
    timeZone: clock.timeZone,
    month: "short",
    day: "numeric",
  };

  if (!sameYear) options.year = "numeric";

  return new Intl.DateTimeFormat("en-US", options).format(date);
};

const UNITS = [
  ["day", 86_400],
  ["hour", 3_600],
  ["minute", 60],
] as const;

/** "just now", "2 minutes ago", "3 days ago". */
export const ageOf = (iso: string, clock: Clock) => {
  const seconds = Math.max(0, (clock.now.getTime() - new Date(iso).getTime()) / 1000);
  const unit = UNITS.find(([, size]) => seconds >= size);

  if (unit === undefined) return "just now";
  const count = Math.floor(seconds / unit[1]);

  return `${count} ${unit[0]}${count === 1 ? "" : "s"} ago`;
};

const bytesOf = (base64url: string) => {
  const base64 = base64url.replace(/-/g, "+").replace(/_/g, "/");

  return Uint8Array.from(atob(base64.padEnd(Math.ceil(base64.length / 4) * 4, "=")), (c) =>
    c.charCodeAt(0)
  );
};

/** The first six bytes of a key as three hex pairs, "a3f9·0c71·77e2"; "unreadable key" if it isn't base64url. */
export const fingerprintOf = (key: string) => {
  let bytes: Uint8Array;

  try {
    bytes = bytesOf(key);
  } catch {
    return "unreadable key";
  }

  if (bytes.length < 6) return "unreadable key";
  const hex = Array.from(bytes.slice(0, 6), (b) => b.toString(16).padStart(2, "0")).join("");

  return `${hex.slice(0, 4)}·${hex.slice(4, 8)}·${hex.slice(8, 12)}`;
};

/** "1 host", "3 hosts". */
export const countOf = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;
