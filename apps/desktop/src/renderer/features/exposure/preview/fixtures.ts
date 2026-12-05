/**
 * Exposure fixtures (Paper E1–E4): the ledger Workspace's three Services, abstract names only.
 * `api` has two routes that differ from the code, the first linked to a High Vulnerability.
 */
import {
  type ExposureRoute,
  type ExposureService,
  type ExposureSnapshot,
  type ProbeOutcome,
  type SignIn,
  Vulnerability,
  VulnerabilityEvidence,
  VulnerabilityId,
  VulnerabilityLocation,
  WorkspaceId,
} from "@polaris/protocol";

export const LEDGER = WorkspaceId.make("ws-ledger");

const ORIGIN = "http://localhost:4000";

const minutes = (now: number, m: number) => now - m * 60_000;

const route = (
  now: number,
  method: string,
  path: string,
  signIn: SignIn,
  reason: string,
  handler: readonly [string, number],
  probe: readonly [ProbeOutcome, number | null] | null = null
): ExposureRoute => ({
  method,
  path,
  signIn,
  reason,
  handler: { file: handler[0], line: handler[1] },
  probe:
    probe === null
      ? null
      : {
          outcome: probe[0],
          status: probe[1],
          url: `${ORIGIN}${path.replaceAll(/:[a-z]+/gi, "1")}`,
          sendId: `send${path.replaceAll(/[^a-z0-9]+/gi, "-")}`,
          at: minutes(now, 4),
        },
});

const NONE = "No guard, middleware or handler check for sign-in";

const ADMIN = "Guarded by requireAdmin at apps/api/src/routes/admin.ts:90";

const AUTH = "Guarded by requireAuth at apps/api/src/app.ts:31";

const RESOURCES = [
  "accounts",
  "entries",
  "statements",
  "payees",
  "transfers",
  "cards",
  "budgets",
  "reports",
  "invoices",
  "customers",
  "rules",
  "tags",
  "exports",
  "imports",
  "members",
  "settings",
];

const signedIn = (now: number) =>
  RESOURCES.flatMap((res, i) => [
    route(
      now,
      "GET",
      `/v1/${res}`,
      "required",
      AUTH,
      [`apps/api/src/routes/${res}.ts`, 12],
      ["sign-in", 401]
    ),
    route(
      now,
      i % 2 === 0 ? "POST" : "GET",
      `/v1/${res}/:id`,
      "required",
      AUTH,
      [`apps/api/src/routes/${res}.ts`, 34],
      i % 2 === 0 ? null : ["sign-in", 401]
    ),
  ]);

export const apiRoutes = (now: number): ReadonlyArray<ExposureRoute> => [
  route(
    now,
    "GET",
    "/healthz",
    "public",
    NONE,
    ["apps/api/src/routes/health.ts", 4],
    ["open", 200]
  ),
  route(
    now,
    "GET",
    "/v1/status",
    "public",
    NONE,
    ["apps/api/src/routes/status.ts", 9],
    ["open", 200]
  ),
  route(
    now,
    "GET",
    "/admin/exports/:id",
    "required",
    ADMIN,
    ["apps/api/src/routes/admin.ts", 88],
    ["open", 200]
  ),
  route(
    now,
    "GET",
    "/v1/fx-rates",
    "public",
    NONE,
    ["apps/api/src/routes/rates.ts", 22],
    ["sign-in", 401]
  ),
  route(
    now,
    "GET",
    "/docs/openapi.json",
    "public",
    NONE,
    ["apps/api/src/routes/docs.ts", 6],
    ["open", 200]
  ),
  route(now, "POST", "/auth/login", "public", NONE, ["apps/api/src/routes/auth.ts", 31]),
  route(now, "POST", "/webhooks/github", "public", NONE, ["apps/api/src/routes/webhooks.ts", 40]),
  route(now, "POST", "/auth/password-reset", "public", NONE, ["apps/api/src/routes/auth.ts", 58]),
  route(
    now,
    "GET",
    "/invoices/:id/pdf",
    "unclear",
    "The handler reads req.user; whether it refuses without it is for the probe to settle",
    ["apps/api/src/routes/invoices.ts", 140]
  ),
  ...signedIn(now),
];

const service = (
  s: Partial<ExposureService> & Pick<ExposureService, "id" | "name">
): ExposureService => ({
  kind: "api",
  frameworks: [],
  dockerfile: null,
  origin: null,
  originSource: null,
  originVariable: `${s.name}.origin`,
  routes: [],
  incomplete: [],
  probedAt: null,
  ...s,
});

export const ledgerServices = (now: number): ReadonlyArray<ExposureService> => [
  service({
    id: "apps/api",
    name: "api",
    frameworks: ["hono"],
    origin: ORIGIN,
    originSource: "inferred",
    routes: apiRoutes(now),
    probedAt: minutes(now, 4),
  }),
  service({
    id: "apps/web",
    name: "web",
    kind: "web",
    frameworks: ["next"],
    origin: "http://localhost:3000",
    originSource: "inferred",
    routes: [
      route(now, "GET", "/", "public", NONE, ["apps/web/app/page.tsx", 1], ["open", 200]),
      route(
        now,
        "GET",
        "/pricing",
        "public",
        NONE,
        ["apps/web/app/pricing/page.tsx", 1],
        ["open", 200]
      ),
      route(
        now,
        "GET",
        "/sign-in",
        "public",
        NONE,
        ["apps/web/app/sign-in/page.tsx", 1],
        ["open", 200]
      ),
      route(
        now,
        "GET",
        "/blog/[slug]",
        "public",
        NONE,
        ["apps/web/app/blog/[slug]/page.tsx", 1],
        ["open", 200]
      ),
      route(
        now,
        "GET",
        "/changelog",
        "public",
        NONE,
        ["apps/web/app/changelog/page.tsx", 1],
        ["open", 200]
      ),
      route(
        now,
        "GET",
        "/dashboard",
        "required",
        "Clerk's middleware protects every route but the public list",
        ["apps/web/app/dashboard/page.tsx", 1],
        ["sign-in", 307]
      ),
    ],
  }),
  service({
    id: "apps/worker",
    name: "billing-worker",
    kind: "worker",
    frameworks: ["docker"],
    dockerfile: "apps/worker/Dockerfile",
  }),
];

export const snapshot = (
  now: number,
  services: ReadonlyArray<ExposureService> = ledgerServices(now),
  scannedAt = now
): ExposureSnapshot => ({ services, listingTruncated: false, scannedAt });

/** The High Vulnerability a Sweep recorded on `GET /admin/exports/:id`. */
export const exportsVulnerability = (now: number) =>
  new Vulnerability({
    id: VulnerabilityId.make("V-3"),
    workspaceId: LEDGER,
    title: "Admin exports download without signing in",
    severity: "high",
    locations: [
      VulnerabilityLocation.cases.Route.make({ service: "api", route: "GET /admin/exports/:id" }),
    ],
    description: "The export route is registered before the admin guard applies.",
    attackScenario: "Anyone who guesses an export id downloads it.",
    suggestedFix: null,
    evidence: VulnerabilityEvidence.cases.Reasoned.make({}),
    cwe: null,
    status: "open",
    dismissal: null,
    proposedDismissal: null,
    fingerprints: [],
    credits: [],
    fixes: [],
    fixedBy: null,
    links: [],
    mergedInto: null,
    merged: [],
    recordedAt: new Date(minutes(now, 18)).toISOString(),
    updatedAt: new Date(minutes(now, 18)).toISOString(),
  });
