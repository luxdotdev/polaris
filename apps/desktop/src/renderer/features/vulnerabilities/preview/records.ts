/**
 * Paper V1–V5's parcelbox, as records: seven Open Vulnerabilities (one with an agent's proposed
 * dismissal, one disputed between two Sweeps), three Fixed, one Dismissed, and seven Sweeps.
 */
import {
  DismissalProposal,
  Dismissal,
  EvidenceAttachment,
  Actor,
  SessionId,
  type Severity,
  Sweep,
  SweepCoverage,
  SweepCredit,
  SweepId,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityFix,
  VulnerabilityId,
  VulnerabilityLocation,
  WorkspaceId,
} from "@polaris/protocol";
import { Struct } from "effect";

export const PARCELBOX = WorkspaceId.make("w-parcelbox");

const HOUR = 3_600_000;

/** `hours` before `now`, as an ISO timestamp. */
const before = (now: number, hours: number) => new Date(now - hours * HOUR).toISOString();

export const sweepSession = (n: number) => SessionId.make(`s-sweep-${n}`);

export const FIX_SESSION = SessionId.make("s-fix-uploads");

export const EXPORT_FIX_SESSION = SessionId.make("s-fix-export");

const CODEX = { harness: "codex", model: "gpt-6.1" } as const;

const CLAUDE = { harness: "claude", model: "opus-5.5" } as const;

export const SWEEP_RUNNERS = {
  1: CODEX,
  2: CLAUDE,
  3: CODEX,
  4: CLAUDE,
  5: CODEX,
  6: CLAUDE,
  7: CLAUDE,
};

const code = (path: string, line: number) =>
  VulnerabilityLocation.cases.Code.make({ path, lines: { start: line, end: line } });

const reasoned = VulnerabilityEvidence.cases.Reasoned.make({});

const test = (path: string, name: string) =>
  VulnerabilityEvidence.cases.Proved.make({
    attachments: [EvidenceAttachment.cases.Test.make({ path, name })],
  });

const credit = (now: number, sweep: number, severity: Severity, hours: number) =>
  new SweepCredit({ sweepId: SweepId.make(`S-${sweep}`), severity, at: before(now, hours) });

interface Spec {
  readonly n: number;
  readonly title: string;
  readonly severity: Severity;
  readonly at: ReturnType<typeof code>;
  readonly description: string;
  readonly attackScenario: string;
  readonly evidence?: typeof VulnerabilityEvidence.Type;
  readonly credits: ReadonlyArray<SweepCredit>;
  readonly hours: number;
  readonly change?: Partial<typeof Vulnerability.Type>;
}

const record = (s: Spec) =>
  new Vulnerability({
    id: VulnerabilityId.make(`V-${s.n}`),
    workspaceId: PARCELBOX,
    title: s.title,
    severity: s.severity,
    locations: [s.at],
    description: s.description,
    attackScenario: s.attackScenario,
    suggestedFix: null,
    evidence: s.evidence ?? reasoned,
    cwe: null,
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: [],
    credits: s.credits,
    fixes: [],
    fixedBy: null,
    links: [],
    mergedInto: null,
    merged: [],
    recordedAt: s.credits[0]?.at ?? new Date(0).toISOString(),
    updatedAt: s.credits.at(-1)?.at ?? new Date(0).toISOString(),
    ...s.change,
  });

const fix = (
  now: number,
  runner: { readonly harness: string; readonly model: string },
  sessionId: SessionId,
  change: { commit: string | null; note: string; afterSweep: number; hours: number }
) =>
  new VulnerabilityFix({
    sessionId,
    ...runner,
    commit: change.commit,
    note: change.note,
    afterSweep: change.afterSweep,
    at: before(now, change.hours),
  });

const openRecords = (now: number) => [
  record({
    n: 1,
    title: "Shared links use ids anyone can guess",
    severity: "critical",
    at: code("api/share/links.ts", 31),
    description:
      "Share links are numbered in order, so anyone can walk the ids and open other people's parcels.",
    attackScenario: "Anyone without signing in fetches /s/1, /s/2… and reads every shared parcel.",
    evidence: test("api/share/links.test.ts", "ids are not sequential"),
    credits: [credit(now, 2, "critical", 72)],
    hours: 72,
  }),
  record({
    n: 7,
    title: "Uploaded HTML is served inline on the app's origin",
    severity: "critical",
    at: code("api/uploads/serve.ts", 48),
    description:
      "Anyone with a share link can upload an .html file. The file route sends it back with the uploader's content type and no attachment header, so its script runs as whoever opens the link, with their session.",
    attackScenario:
      "An uploader shares a link to an HTML file whose script reads the opener's session.",
    evidence: VulnerabilityEvidence.cases.Proved.make({
      attachments: [
        EvidenceAttachment.cases.Repro.make({
          command: "curl -F file=@note.html localhost:4000/api/uploads",
          output:
            '201  {"id": "u_8f2a"}\n$ curl -I localhost:4000/f/u_8f2a\n200  content-type: text/html   (no content-disposition)',
        }),
        EvidenceAttachment.cases.Test.make({
          path: "uploads.serve.test.ts",
          name: "html is sent as an attachment",
        }),
      ],
    }),
    credits: [credit(now, 2, "high", 50), credit(now, 5, "critical", 8)],
    hours: 50,
    change: {
      locations: [code("api/uploads/serve.ts", 48), code("api/uploads/store.ts", 22)],
      fixes: [
        fix(now, CODEX, FIX_SESSION, {
          commit: null,
          note: "send uploads as attachments",
          afterSweep: 5,
          hours: 0.07,
        }),
      ],
    },
  }),
  record({
    n: 3,
    title: "Admin export skips the organization check",
    severity: "high",
    at: code("api/admin/export.ts", 19),
    description:
      "The export route checks that the caller is an admin, but not of which organization.",
    attackScenario: "An admin of one organization exports another organization's parcels.",
    evidence: test("api/admin/export.test.ts", "export stays in the caller's organization"),
    credits: [credit(now, 2, "high", 48)],
    hours: 48,
    change: {
      fixes: [
        fix(now, CLAUDE, EXPORT_FIX_SESSION, {
          commit: "9b04c7e",
          note: "check the organization on export",
          afterSweep: 6,
          hours: 2,
        }),
      ],
    },
  }),
  record({
    n: 4,
    title: "Reset token still works after it is used",
    severity: "high",
    at: code("auth/reset.ts", 77),
    description: "A reset token is never marked used, so it can set the password again.",
    attackScenario: "Someone who reads an old reset email resets the password a second time.",
    credits: [credit(now, 1, "high", 96)],
    hours: 96,
  }),
  record({
    n: 5,
    title: "Sign-in has no rate limit",
    severity: "medium",
    at: code("auth/login.ts", 12),
    description: "Sign-in accepts unlimited attempts per account and per address.",
    attackScenario: "Anyone guesses passwords against a known email without being slowed.",
    credits: [credit(now, 1, "medium", 96), credit(now, 5, "medium", 8)],
    hours: 96,
    change: { preExisting: true },
  }),
  record({
    n: 9,
    title: "Debug route is mounted outside tests",
    severity: "medium",
    at: code("api/debug.ts", 5),
    description:
      "The debug router answers /__debug/state with the server's config and live session count. S3 read it as mounted in every environment; nothing shows it reachable yet.",
    attackScenario: "Anyone fetches /__debug/state and reads the server's config.",
    credits: [credit(now, 3, "medium", 26)],
    hours: 26,
    change: {
      proposedDismissal: new DismissalProposal({
        reason: "used-in-tests",
        note: "app.ts only mounts the debug router when NODE_ENV is test, and the production image sets it to production. The route can't be reached outside the test server.",
        sessionId: sweepSession(3),
        at: before(now, 24),
      }),
    },
  }),
  record({
    n: 10,
    title: "No Content-Security-Policy header",
    severity: "low",
    at: code("web/server.ts", 88),
    description: "Pages are served without a Content-Security-Policy.",
    attackScenario: "An injected script runs with nothing to stop it.",
    credits: [credit(now, 4, "low", 24)],
    hours: 24,
    change: { preExisting: true },
  }),
];

const closedRecords = (now: number) => [
  record({
    n: 2,
    title: "Reset link never expires",
    severity: "high",
    at: code("auth/reset.ts", 52),
    description:
      "A password reset link kept working until it was used, however old, so a link in a leaked inbox could take over the account.",
    attackScenario: "Someone with an old reset email takes over the account.",
    evidence: test("reset.expiry.test.ts", "a link older than 30 minutes is refused"),
    credits: [credit(now, 1, "high", 96)],
    hours: 96,
    change: {
      status: "fixed",
      fixedBy: SweepId.make("S-6"),
      fixes: [
        fix(now, CODEX, SessionId.make("s-fix-reset"), {
          commit: "7c2d1e4",
          note: "reset links expire after 30 minutes",
          afterSweep: 4,
          hours: 24,
        }),
      ],
    },
  }),
  record({
    n: 6,
    title: "Upload accepts files over the size limit",
    severity: "medium",
    at: code("api/uploads/store.ts", 9),
    description: "The size limit is checked after the whole file is stored.",
    attackScenario: "Anyone with a share link fills the disk.",
    evidence: test("api/uploads/store.test.ts", "a file over the limit is refused"),
    credits: [credit(now, 2, "medium", 48)],
    hours: 48,
    change: { status: "fixed", fixedBy: SweepId.make("S-5") },
  }),
  record({
    n: 8,
    title: "Session cookie is missing the Secure flag",
    severity: "low",
    at: code("auth/session.ts", 30),
    description: "The session cookie can be sent over plain HTTP.",
    attackScenario: "Someone on the same network reads the cookie from an HTTP request.",
    credits: [credit(now, 1, "low", 96)],
    hours: 96,
    change: { status: "fixed", fixedBy: SweepId.make("S-4") },
  }),
  record({
    n: 11,
    title: "Stack traces in error pages",
    severity: "low",
    at: code("web/errors.ts", 14),
    description: "Error pages print the stack trace.",
    attackScenario: "Anyone reads file paths from a failed request.",
    credits: [credit(now, 4, "low", 24)],
    hours: 24,
    change: {
      status: "dismissed",
      dismissal: new Dismissal({
        reason: "mitigated",
        note: "Production renders the generic error page; stacks only print in development.",
        by: Actor.cases.Client.make({}),
        at: before(now, 20),
        imported: null,
      }),
    },
  }),
];

export const fixtureVulnerabilities = (now: number): ReadonlyArray<Vulnerability> => [
  ...openRecords(now),
  ...closedRecords(now),
];

interface SweepSpec {
  readonly n: 1 | 2 | 3 | 4 | 5 | 6 | 7;
  readonly scope: string;
  readonly hours: number;
  readonly found: ReadonlyArray<number>;
  readonly noLongerFound?: ReadonlyArray<number>;
  readonly fixed?: ReadonlyArray<number>;
  readonly clean: ReadonlyArray<string>;
  readonly notChecked: ReadonlyArray<string>;
  readonly running?: boolean;
}

const ids = (ns: ReadonlyArray<number>) => ns.map((n) => VulnerabilityId.make(`V-${n}`));

const sweep = (now: number, s: SweepSpec) =>
  new Sweep({
    id: SweepId.make(`S-${s.n}`),
    workspaceId: PARCELBOX,
    sessionId: sweepSession(s.n),
    ...SWEEP_RUNNERS[s.n],
    source: null,
    scope: s.scope,
    coverage:
      s.running === true ? null : new SweepCoverage({ clean: s.clean, notChecked: s.notChecked }),
    found: ids(s.found),
    noLongerFound: ids(s.noLongerFound ?? []),
    fixed: ids(s.fixed ?? []),
    startedAt: before(now, s.hours + 0.5),
    endedAt: s.running === true ? null : before(now, s.hours),
  });

const files = (dir: string, names: ReadonlyArray<string>) => names.map((n) => `${dir}${n}.ts`);

export const fixtureSweeps = (now: number): ReadonlyArray<Sweep> => [
  sweep(now, {
    n: 1,
    scope: "Sign-in and sessions",
    hours: 96,
    found: [4, 5, 2, 8],
    clean: files("auth/", [
      "logout",
      "me",
      "verify",
      "invite",
      "password",
      "tokens",
      "csrf",
      "mfa",
    ]),
    notChecked: ["auth/oauth/callback.ts", "auth/magic-link.ts"],
  }),
  sweep(now, {
    n: 2,
    scope: "Authorization and uploads",
    hours: 48,
    found: [1, 7, 3, 6],
    clean: [
      ...files("api/files/", ["list", "rename", "delete", "move", "copy"]),
      ...files("api/share/", ["create", "revoke", "list"]),
      ...files("api/orgs/", ["members", "invite", "leave", "roles"]),
      ...files("api/uploads/", ["store", "list", "delete"]),
      ...files("api/", ["health", "search", "me", "settings"]),
    ],
    notChecked: ["api/admin/import.ts", "api/billing/webhook.ts", "api/billing/portal.ts"],
  }),
  sweep(now, {
    n: 3,
    scope: "Config and debug routes",
    hours: 26,
    found: [9],
    clean: files("config/", ["env", "flags", "logging", "cors", "db", "cache", "mail"]),
    notChecked: ["workers/thumbnails/"],
  }),
  sweep(now, {
    n: 4,
    scope: "Headers and CSP",
    hours: 24,
    found: [10, 11],
    noLongerFound: [8],
    fixed: [8],
    clean: files("web/", ["static", "cookies", "cors", "redirects", "robots"]),
    notChecked: [],
  }),
  sweep(now, {
    n: 5,
    scope: "Uploads, second look",
    hours: 8,
    found: [7, 5],
    noLongerFound: [6, 2],
    fixed: [6],
    clean: files("api/uploads/", [
      "list",
      "delete",
      "thumbs",
      "limits",
      "resume",
      "mime",
      "scan",
      "quota",
      "purge",
    ]),
    notChecked: [],
  }),
  sweep(now, {
    n: 6,
    scope: "Re-check fixed and open",
    hours: 6,
    found: [],
    noLongerFound: [2],
    fixed: [2],
    clean: ["auth/reset.ts"],
    notChecked: [],
  }),
  sweep(now, {
    n: 7,
    scope: "Billing routes",
    hours: 0.2,
    found: [],
    clean: [],
    notChecked: [],
    running: true,
  }),
];

/** A copy of `v` with `patch` applied (a Schema class doesn't spread). */
export const patchVulnerability = (
  v: Vulnerability,
  patch: Partial<typeof Vulnerability.Type>
): Vulnerability =>
  new Vulnerability({
    id: v.id,
    workspaceId: v.workspaceId,
    title: v.title,
    severity: v.severity,
    locations: v.locations,
    description: v.description,
    attackScenario: v.attackScenario,
    suggestedFix: v.suggestedFix,
    evidence: v.evidence,
    cwe: v.cwe,
    status: v.status,
    dismissal: v.dismissal,
    proposedDismissal: v.proposedDismissal,
    fingerprints: v.fingerprints,
    credits: v.credits,
    fixes: v.fixes,
    fixedBy: v.fixedBy,
    links: v.links,
    mergedInto: v.mergedInto,
    merged: v.merged,
    recordedAt: v.recordedAt,
    updatedAt: v.updatedAt,
    ...Struct.pick(v, ["reopenedByUser", "lastLeadDismissal"]),
    ...patch,
  });

/** A copy of `s` with `patch` applied. */
export const patchSweep = (s: Sweep, patch: Partial<typeof Sweep.Type>): Sweep =>
  new Sweep({
    id: s.id,
    workspaceId: s.workspaceId,
    sessionId: s.sessionId,
    harness: s.harness,
    model: s.model,
    source: s.source,
    scope: s.scope,
    coverage: s.coverage,
    found: s.found,
    noLongerFound: s.noLongerFound,
    fixed: s.fixed,
    startedAt: s.startedAt,
    endedAt: s.endedAt,
    ...patch,
  });

/** `n` Open Medium records, as an imported report brings them: for scale tests and previews. */
export const importedVulnerabilities = (now: number, n: number): ReadonlyArray<Vulnerability> => {
  const template = fixtureVulnerabilities(now).find((v) => v.id === "V-4");

  if (template === undefined) return [];

  return Array.from({ length: n }, (_, i) =>
    patchVulnerability(template, {
      id: VulnerabilityId.make(`V-${1000 + i}`),
      title: `Imported finding ${i}`,
      severity: "medium",
      status: "open",
      fixes: [],
      proposedDismissal: null,
    })
  );
};

/** `n` finished Sweeps, newest last. */
export const importedSweeps = (now: number, n: number): ReadonlyArray<Sweep> => {
  const template = fixtureSweeps(now)[0];

  if (template === undefined) return [];

  return Array.from({ length: n }, (_, i) =>
    patchSweep(template, { id: SweepId.make(`S-${i + 1}`), scope: `Imported run ${i + 1}` })
  );
};
