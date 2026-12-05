/**
 * Ids as a row reads them (DESIGN.md, Polaris tools): an Attempt or worker ref as its Task's,
 * a session by its title or short id, a head as git shows it short. Whole ids stay in Show raw.
 */
import type { Segment } from "./types.ts";

const UUID = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";

// `mcp:<hash>:<task>:attempt` or `<constellation uuid>:<task>:attempt`, and `:worker` alike.
const OWNER = `(?:mcp:)?(?:[0-9a-f]{16,}|${UUID})`;

const REF = new RegExp(`${OWNER}:([^\\s:'"]+):(attempt|worker)`, "gi");

const SESSION_ID = new RegExp(`\\b(?:session_)?(${UUID})\\b`, "gi");

const HEAD = /\b[0-9a-f]{40}\b/g;

const COMMAND = new RegExp(`\\bbackground command exec-${UUID}`, "gi");

const WORKER_REF = new RegExp(`^${OWNER}:([^\\s:]+):worker$`, "i");

const BARE_SESSION = new RegExp(`^(?:session_)?(${UUID})$`, "i");

/** A session id short: its first eight hex digits ("bfc65d59"). */
export const shortSession = (id: string) => BARE_SESSION.exec(id)?.[1]?.slice(0, 8) ?? id;

/** Whether `text` is a whole session id or worker ref, not a title or a query. */
export const isSessionId = (text: string) => BARE_SESSION.test(text) || WORKER_REF.test(text);

/** Any id in prose as the row reads it: "B4's Attempt", "P4's worker", "bfc65d59", "3f9c2e1". */
export const scrubIds = (text: string) =>
  text
    .replace(COMMAND, "background command")
    .replace(REF, (_, task: string, kind: string) =>
      kind.toLowerCase() === "attempt" ? `${task}'s Attempt` : `${task}'s worker`
    )
    .replace(SESSION_ID, (_, uuid: string) => uuid.slice(0, 8))
    .replace(HEAD, (head) => head.slice(0, 7));

/**
 * A session the row names: its title, looked up on the row's Host when shown, else this
 * fallback (a worker ref as "P4's worker", an id short in mono, a title as given).
 */
export const sessionSegment = (ref: string): Segment => {
  const worker = WORKER_REF.exec(ref)?.[1];

  if (worker !== undefined) return { text: `${worker}'s worker`, session: ref };

  if (BARE_SESSION.test(ref)) return { text: shortSession(ref), mono: true, session: ref };

  return { text: ref };
};
