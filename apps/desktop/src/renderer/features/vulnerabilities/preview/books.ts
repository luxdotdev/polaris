/**
 * parcelbox's books (ADR 0146), as records: the Workspace directory holds V-1..V-11; the live
 * fix/upload-disposition Worktree one record; two removed Worktrees of the "Harden sign-in"
 * Constellation three more, one of them dismissed by its Lead; and that Constellation's Loop.
 */
import {
  Actor,
  ConstellationId,
  Dismissal,
  LeadActor,
  LeadDismissal,
  LeadDismissalRecord,
  SessionId,
  type Sweep,
  SweepCredit,
  SweepId,
  TaskId,
  type Vulnerability,
  VulnerabilityBookKey,
  VulnerabilityId,
  VulnerabilityLocation,
  WorktreeId,
} from "@polaris/protocol";
import {
  fixtureSweeps,
  fixtureVulnerabilities,
  patchSweep,
  patchVulnerability,
} from "./records.ts";
import type { ListedBook, ListedLoop } from "./fixtureApi.ts";

const HOUR = 3_600_000;

const before = (now: number, hours: number) => new Date(now - hours * HOUR).toISOString();

const ROOT = "/home/dev/code/parcelbox.worktrees";

export const HARDEN = ConstellationId.make("c-harden-sign-in");

export const HARDEN_LOOP = TaskId.make("L1");

export const LEAD_SESSION = SessionId.make("s-lead-harden");

const SESSION_COOKIE = WorktreeId.make("wt-session-cookie");

const CSRF_ORIGIN = WorktreeId.make("wt-csrf-origin");

const UPLOAD = WorktreeId.make("wt-upload-disposition");

export const WORKSPACE_KEY = VulnerabilityBookKey.cases.Workspace.make({});

/** A first-generation Worktree book whose Sweeps were stamped with its marker. */
const worktreeKey = (worktreeId: WorktreeId, identity: string) => ({
  ...VulnerabilityBookKey.cases.Worktree.make({ worktreeId, generation: 1, identity }),
  identity,
});

export const SESSION_COOKIE_KEY = worktreeKey(SESSION_COOKIE, "marker-session-cookie");

const CSRF_KEY = worktreeKey(CSRF_ORIGIN, "marker-csrf-origin");

export const UPLOAD_KEY = worktreeKey(UPLOAD, "marker-upload");

const ORIGIN = { constellationId: HARDEN, constellation: "Harden sign-in" };

const sweepIn = (
  now: number,
  n: number,
  key: ReturnType<typeof worktreeKey>,
  scope: string,
  found: ReadonlyArray<number>,
  hours: number,
  loop: boolean
): Sweep => {
  const template = fixtureSweeps(now)[0];

  if (template === undefined) throw new Error("fixture sweeps are empty");

  return patchSweep(template, {
    id: SweepId.make(`S-${n}`),
    sessionId: SessionId.make(`s-sweep-${n}`),
    worktreeId: key.worktreeId,
    checkoutGeneration: key.generation,
    checkoutIdentity: key.identity,
    scope,
    found: found.map((f) => VulnerabilityId.make(`V-${f}`)),
    noLongerFound: [],
    fixed: [],
    startedAt: before(now, hours + 0.5),
    endedAt: before(now, hours),
    loopOrigin: loop ? { constellationId: HARDEN, taskId: HARDEN_LOOP, round: 1 } : null,
  });
};

export const bookSweeps = (now: number): ReadonlyArray<Sweep> => [
  sweepIn(now, 8, SESSION_COOKIE_KEY, "Session cookies", [12, 13], 30, true),
  sweepIn(now, 9, SESSION_COOKIE_KEY, "Session cookies, second pair", [12, 13], 29, true),
  sweepIn(now, 10, CSRF_KEY, "CSRF and origin checks", [14], 20, true),
  sweepIn(now, 11, UPLOAD_KEY, "Upload headers", [15], 3, false),
];

const credits = (now: number, sweeps: ReadonlyArray<number>, severity: Vulnerability["severity"]) =>
  sweeps.map(
    (n) => new SweepCredit({ sweepId: SweepId.make(`S-${n}`), severity, at: before(now, 29) })
  );

/** A Lead's own dismissal, on the proposal of the Sweep that found it. */
const LEAD_STAMP = new LeadDismissal({
  lead: new LeadActor({
    constellationId: HARDEN,
    sessionId: LEAD_SESSION,
    harness: "claude",
    model: "opus-5.5",
  }),
  proposedBy: SessionId.make("s-sweep-9"),
});

const leadDismissal = (now: number, hours = 18) =>
  new Dismissal({
    reason: "false-positive",
    note: "The refresh handler logs only the token's hash; checked against auth/refresh.ts:41.",
    by: Actor.cases.Client.make({}),
    at: before(now, hours),
    imported: null,
    lead: LEAD_STAMP,
  });

/** What the record keeps of the Lead's last dismissal, through a reopen. */
export const leadRecord = (dismissal: Dismissal, reopenedAt: string | null) =>
  new LeadDismissalRecord({
    dismissal: LEAD_STAMP,
    reason: dismissal.reason,
    note: dismissal.note ?? "",
    at: dismissal.at,
    reopenedAt,
  });

export const bookVulnerabilities = (now: number): ReadonlyArray<Vulnerability> => {
  const template = fixtureVulnerabilities(now).find((v) => v.id === "V-4");

  if (template === undefined) return [];

  const make = (
    n: number,
    title: string,
    severity: Vulnerability["severity"],
    sweeps: ReadonlyArray<number>,
    found: readonly [path: string, line: number, description: string, attack: string],
    patch: Partial<typeof Vulnerability.Type> = {}
  ) =>
    patchVulnerability(template, {
      id: VulnerabilityId.make(`V-${n}`),
      title,
      severity,
      locations: [
        VulnerabilityLocation.cases.Code.make({
          path: found[0],
          lines: { start: found[1], end: found[1] },
        }),
      ],
      description: found[2],
      attackScenario: found[3],
      status: "open",
      fixes: [],
      fixedBy: null,
      proposedDismissal: null,
      dismissal: null,
      credits: credits(now, sweeps, severity),
      recordedAt: before(now, 29),
      updatedAt: before(now, 18),
      ...patch,
    });

  return [
    make(
      12,
      "Session cookie is sent without SameSite",
      "high",
      [8, 9],
      [
        "auth/session.ts",
        24,
        "The session cookie is set without SameSite, so other sites' forms send it along.",
        "A page on another site posts to /account/email and changes the signed-in user's address.",
      ]
    ),
    make(
      13,
      "Refresh token is written to the debug log",
      "medium",
      [8, 9],
      [
        "auth/refresh.ts",
        41,
        "The refresh handler logs the request body, refresh token included, at debug level.",
        "Anyone who can read the debug log replays the token and stays signed in.",
      ],
      {
        status: "dismissed",
        dismissal: leadDismissal(now),
        lastLeadDismissal: leadRecord(leadDismissal(now), null),
      }
    ),
    make(
      14,
      "Origin check accepts any subdomain",
      "medium",
      [10],
      [
        "api/csrf.ts",
        17,
        "The origin check matches any host ending in the app's domain, a look-alike domain too.",
        "A page on a look-alike domain passes the check and submits forms as the user.",
      ]
    ),
    make(
      16,
      "Token form is cached by the browser",
      "low",
      [10],
      [
        "web/token.tsx",
        58,
        "The API token page is served without Cache-Control: no-store.",
        "Someone at a shared computer opens the page from the browser's history and reads the token.",
      ],
      {
        reopenedByUser: true,
        lastLeadDismissal: leadRecord(leadDismissal(now, 20), before(now, 6)),
      }
    ),
    make(
      15,
      "Upload response lacks nosniff",
      "low",
      [11],
      [
        "api/uploads/serve.ts",
        33,
        "Uploaded files are served without X-Content-Type-Options: nosniff.",
        "A browser sniffs an uploaded text file as HTML and runs its script on the app's origin.",
      ]
    ),
  ];
};

/** Each record's home book: the Workspace directory unless listed here. */
export const BOOK_HOMES: ReadonlyArray<readonly [number, VulnerabilityBookKey]> = [
  [12, SESSION_COOKIE_KEY],
  [13, SESSION_COOKIE_KEY],
  [14, CSRF_KEY],
  [16, CSRF_KEY],
  [15, UPLOAD_KEY],
];

/** The listing's books before their counts: the Daemon's order, Workspace directory first. */
export const listedBooks = (now: number): ReadonlyArray<ListedBook> => [
  {
    key: WORKSPACE_KEY,
    handle: "workspace",
    state: "live",
    path: null,
    branch: null,
    origin: null,
    removedAt: null,
    sweeps: 7,
    lastSweepAt: before(now, 0.7),
  },
  {
    key: UPLOAD_KEY,
    handle: "S-11",
    state: "live",
    path: `${ROOT}/fix-upload-disposition`,
    branch: "fix/upload-disposition",
    origin: null,
    removedAt: null,
    sweeps: 1,
    lastSweepAt: before(now, 3.5),
  },
  {
    key: CSRF_KEY,
    handle: "S-10",
    state: "removed",
    path: `${ROOT}/csrf-origin`,
    branch: "fix/csrf-origin",
    origin: { ...ORIGIN, taskId: TaskId.make("F2") },
    removedAt: before(now, 12),
    sweeps: 1,
    lastSweepAt: before(now, 20.5),
  },
  {
    key: SESSION_COOKIE_KEY,
    handle: "S-8",
    state: "removed",
    path: `${ROOT}/session-cookie`,
    branch: "fix/session-cookie",
    origin: { ...ORIGIN, taskId: TaskId.make("F1") },
    removedAt: before(now, 14),
    sweeps: 2,
    lastSweepAt: before(now, 29.5),
  },
];

export const bookLoops = (): ReadonlyArray<ListedLoop> => [
  {
    constellationId: HARDEN,
    constellation: "Harden sign-in",
    taskId: HARDEN_LOOP,
    title: "Sign-in security loop",
    round: 2,
  },
];

/** parcelbox with its books: the records, and the books for `fixtureVulnerabilitiesApi`. */
export const booksFixture = (now: number) => ({
  records: {
    vulnerabilities: [...fixtureVulnerabilities(now), ...bookVulnerabilities(now)],
    sweeps: [...fixtureSweeps(now), ...bookSweeps(now)],
  },
  books: { books: listedBooks(now), loops: bookLoops(), homes: BOOK_HOMES },
});
