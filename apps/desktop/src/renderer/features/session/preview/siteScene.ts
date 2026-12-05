/**
 * The marketing site's shots (`scripts/siteShots.ts`): `#preview/site` and `site-needs-you`,
 * the shell on an invented team (acme's billing-api on a laptop, a build box and a staging VM).
 */
import {
  ApprovalRequest,
  type Capability,
  CELESTIAL_PLANETS,
  ContextUsage,
  HostId,
  RequestId,
  Turn,
  Sequence,
  type SessionState,
  TurnItem,
  Workspace,
  WorkspaceId,
  Worktree,
  WorktreeId,
} from "@polaris/protocol";
import type { HostView } from "../../../../shared/api.ts";
import { modelFromSnapshot } from "../../../store/hostModel.ts";
import type { SessionModel } from "../../../store/sessionModel.ts";
import { type AppState, initialState, sessionKey } from "../../../store/store.ts";
import { ago, model, session, turn, view } from "./fixtures.ts";

export const SITE_SCENES = ["site", "site-needs-you"] as const;

export type SiteScene = (typeof SITE_SCENES)[number];

const I = TurnItem.cases;

const HOME = "/Users/sam";

const status = (hostId: string, home: string, capabilities: ReadonlyArray<Capability>) => ({
  state: "connected" as const,
  failure: null,
  attempt: 0,
  since: Date.now() - 95_000,
  nextAttemptAt: null,
  host: {
    hostId: HostId.make(hostId),
    hostname: hostId,
    platform: "darwin-arm64" as const,
    daemonVersion: "0.0.0",
    homeDir: home,
    startedAt: "2026-11-29T00:00:00.000Z",
  },
  capabilities,
  epoch: 1,
  latencyMs: null,
  lastSeenAt: null,
});

const host = (
  key: string,
  label: string,
  home: string,
  capabilities: ReadonlyArray<Capability>
): HostView => ({
  key,
  label,
  colour: null,
  alias: key === "local" ? null : key,
  kind: key === "local" ? "local" : "ssh",
  proofHarness: false,
  status: status(`h-${key}`, home, capabilities),
});

/** The invented team's Hosts, shared with Review's site scene. */
export const siteHosts = (capabilities: ReadonlyArray<Capability> = []): Array<HostView> => [
  host("local", "Laptop", HOME, capabilities),
  host("build-box", "build-box", "/home/sam", capabilities),
  host("staging-vm", "staging VM", "/home/sam", capabilities),
];

const space = (id: string, name: string, root = `${HOME}/code`) =>
  new Workspace({
    id: WorkspaceId.make(id),
    path: `${root}/${name}`,
    name,
    isGitRepo: true,
    worktreeRoot: `${root}/${name}.worktrees`,
    hidden: false,
    registeredAt: "2026-11-02T09:00:00.000Z",
  });

const billing = space("w-billing-api", "billing-api");

const web = space("w-acme-web", "acme-web");

const mobile = space("w-mobile-app", "mobile-app");

const worktreeOf = (w: Workspace) =>
  new Worktree({
    id: WorktreeId.make(`wt-${w.name}`),
    workspaceId: w.id,
    path: w.path,
    branch: "main",
    head: "b7c41e0",
    createdBySessionId: null,
    isMain: true,
  });

const at = (w: Workspace) => ({ workspaceId: w.id, cwd: w.path, worktreeId: worktreeOf(w).id });

const planet = (n: number) => CELESTIAL_PLANETS[n % CELESTIAL_PLANETS.length] ?? null;

const command = (id: string, text: string, output: string) =>
  I.CommandExecution.make({
    id,
    command: text,
    cwd: billing.path,
    output,
    exitCode: 0,
    status: "completed",
  });

/** Shown on `site`: Claude Code asks to run the migration on staging, its diff beside it. */
const proration = (): SessionModel => {
  const s = session("s-site-proration", {
    ...at(billing),
    title: "Prorate plan changes mid-cycle",
    state: "needs-you",
    celestial: planet(0),
    turnCount: 2,
    contextUsage: new ContextUsage({ usedTokens: 61_000, windowTokens: 200_000 }),
    createdAt: ago(48 * 60),
  });

  const first = turn(
    s.id,
    0,
    "Customers who upgrade mid-cycle are charged the full new price. Prorate plan changes by the days left in the billing period (BILL-142).",
    "completed"
  );

  const second = turn(
    s.id,
    1,
    "Looks right. Add the credits table and try it on staging.",
    "working"
  );

  return model({
    session: s,
    turns: [
      view(first, [
        I.AssistantMessage.make({
          id: "m1",
          text: "Plan changes now charge the difference for the days left in the period, and a downgrade leaves a credit for the next invoice.",
        }),
        I.FileChange.make({
          id: "f1",
          changes: [
            { path: "src/billing/proration.ts", kind: "modify" },
            { path: "src/billing/proration.test.ts", kind: "modify" },
          ],
          status: "completed",
        }),
      ]),
      view(second, [
        I.AssistantMessage.make({
          id: "m2",
          text: "The credits table is in a new migration and the proration tests pass. Next I'll run the migration on staging and replay last month's upgrades against it.",
        }),
        command(
          "c2",
          "bun test src/billing/proration",
          " ✓ upgrade on day 12 of 30 charges 18 days\n ✓ downgrade leaves a credit\n\n 14 pass, 0 fail\n"
        ),
      ]),
    ],
    pendingApprovals: [
      new ApprovalRequest({
        id: RequestId.make("r-site-migrate"),
        sessionId: s.id,
        turnId: second.id,
        kind: "command",
        title: "Run scripts/migrate.sh --env staging",
        detail: "scripts/migrate.sh --env staging",
        options: [],
        openedAt: ago(4 * 60),
      }),
    ],
  });
};

/** Shown on `site-needs-you`: Codex asks how invoice totals round. */
const rounding = (): SessionModel => {
  const s = session("s-site-rounding", {
    ...at(billing),
    harness: "codex",
    model: "gpt-6.1-sol",
    title: "Invoice totals off by a cent",
    state: "needs-you",
    celestial: planet(1),
    turnCount: 1,
    contextUsage: new ContextUsage({ usedTokens: 42_000, windowTokens: 258_000 }),
    createdAt: ago(3 * 3600),
  });

  const asked = turn(
    s.id,
    0,
    "Some invoices total a cent more than their lines add up to. Find out why and fix it.",
    "working"
  );

  const t = new Turn({
    id: asked.id,
    sessionId: s.id,
    index: 0,
    prompt: asked.prompt,
    attachments: [],
    model: "gpt-6.1-sol",
    effort: "high",
    status: "working",
    checkpointBefore: asked.checkpointBefore,
    checkpointAfter: null,
    startedAt: asked.startedAt,
    endedAt: null,
  });

  return model({
    session: s,
    turns: [
      view(t, [
        command(
          "c1",
          'rg -n "roundTax" src',
          "src/invoices/total.ts:41\nsrc/invoices/line.ts:18\n"
        ),
        I.AssistantMessage.make({
          id: "m1",
          text: "Tax is rounded on every line and again on the total, so the two can drift by a cent. Before I change it, one question.",
        }),
      ]),
    ],
    pendingApprovals: [
      new ApprovalRequest({
        id: RequestId.make("r-site-round"),
        sessionId: s.id,
        turnId: t.id,
        kind: "question",
        title: "Should tax round on each line or once on the invoice total?",
        detail:
          "Finance's export expects per-line tax; the payment provider charges the rounded total.",
        options: [
          "Once on the total, and spread the cent over the lines",
          "On each line, as the export does",
        ],
        openedAt: ago(18 * 60),
      }),
    ],
  });
};

interface Seed {
  readonly id: string;
  readonly title: string;
  readonly state: SessionState;
  readonly space: Workspace;
  readonly harness?: string;
  readonly minutes: number;
  readonly asks?: string;
  readonly reply?: string;
}

const SEEDS: ReadonlyArray<Seed> = [
  {
    id: "s-site-webhooks",
    title: "Retry failed webhooks with backoff",
    state: "working",
    space: billing,
    harness: "codex",
    minutes: 25,
  },
  {
    id: "s-site-sdk",
    title: "Upgrade the payments SDK to v18",
    state: "working",
    space: billing,
    minutes: 70,
  },
  {
    id: "s-site-refunds",
    title: "Audit log for refunds",
    state: "idle",
    space: billing,
    minutes: 140,
    reply: "Every refund now writes who issued it and why. 3 files changed.",
  },
  {
    id: "s-site-export",
    title: "Speed up the invoice export",
    state: "dormant",
    space: billing,
    harness: "codex",
    minutes: 60 * 26,
  },
  {
    id: "s-site-tax",
    title: "Show tax before payment",
    state: "needs-you",
    space: web,
    minutes: 9,
    asks: "Run pnpm playwright test checkout",
  },
  {
    id: "s-site-offline",
    title: "Offline cart sync",
    state: "working",
    space: mobile,
    harness: "codex",
    minutes: 50,
  },
];

const seeded = (seed: Seed, index: number): SessionModel => {
  const s = session(seed.id, {
    ...at(seed.space),
    title: seed.title,
    state: seed.state,
    harness: seed.harness ?? "claude",
    model: seed.harness === "codex" ? "gpt-6.1-sol" : "opus",
    celestial: planet(index + 2),
    turnCount: 1,
    lastReplyPreview: seed.reply ?? null,
    createdAt: ago(seed.minutes * 60),
    updatedAt: ago(seed.minutes * 30),
  });

  const pending =
    seed.asks === undefined
      ? []
      : [
          new ApprovalRequest({
            id: RequestId.make(`r-${seed.id}`),
            sessionId: s.id,
            turnId: turn(s.id, 0, "", "working").id,
            kind: "command",
            title: seed.asks,
            detail: seed.asks,
            options: [],
            openedAt: ago(seed.minutes * 60),
          }),
        ];

  return model({ session: s, pendingApprovals: pending });
};

const snapshot = (workspaces: ReadonlyArray<Workspace>, models: ReadonlyArray<SessionModel>) => ({
  ...modelFromSnapshot({
    sequence: Sequence.make(90),
    workspaces: [...workspaces],
    worktrees: workspaces.map(worktreeOf),
    sessions: models.flatMap((m) =>
      m.session === null
        ? []
        : [
            {
              session: m.session,
              pendingApprovals: m.pendingApprovals,
              lastTurnPreview: m.turns.at(-1)?.turn.prompt ?? null,
              subagents: [],
            },
          ]
    ),
  }),
  synchronized: true,
});

/** The scene's store and the session it opens. */
export const siteState = (scene: SiteScene) => {
  const shown = scene === "site" ? proration() : rounding();

  const models = [proration(), rounding(), ...SEEDS.map(seeded)].map((m) =>
    m.session?.id === shown.session?.id ? shown : m
  );

  const state: AppState = {
    ...initialState,
    hosts: siteHosts(),
    hostModels: {
      local: snapshot([web, billing, mobile], models),
      "build-box": snapshot([space("w-data-pipeline", "data-pipeline", "/home/sam/src")], []),
      "staging-vm": snapshot([space("w-infra", "infra", "/home/sam/src")], []),
    },
    sessions: Object.fromEntries(
      models.flatMap((m) => (m.session === null ? [] : [[sessionKey("local", m.session.id), m]]))
    ),
  };

  return { state, hostKey: "local", shown: shown.session?.id ?? null, workspaceId: billing.id };
};

/** `site-needs-you`'s diff: tax rounded once, on the total. */
const ROUNDING_PATCH = `diff --git a/src/invoices/total.ts b/src/invoices/total.ts
--- a/src/invoices/total.ts
+++ b/src/invoices/total.ts
@@ -38,6 +38,6 @@ export function invoiceTotal(lines: ReadonlyArray<Line>): Cents {
   const net = sum(lines.map((l) => l.cents));
-  const tax = sum(lines.map((l) => roundTax(l.cents * l.rate)));
+  const tax = roundTax(sum(lines.map((l) => l.cents * l.rate)));
   return net + tax;
 }
`;

/** The shown session's whole diff: proration, its test and the credits migration. */
const SITE_PATCH = `diff --git a/src/billing/proration.ts b/src/billing/proration.ts
--- a/src/billing/proration.ts
+++ b/src/billing/proration.ts
@@ -12,9 +12,14 @@ export function changePlan(sub: Subscription, next: Plan, today: Date) {
   const period = billingPeriod(sub, today);
-  const charge = next.price;
-  return { charge, credit: 0 };
+  const daysLeft = daysBetween(today, period.end);
+  const share = daysLeft / period.days;
+  const delta = (next.price - sub.plan.price) * share;
+  return delta >= 0
+    ? { charge: roundCents(delta), credit: 0 }
+    : { charge: 0, credit: roundCents(-delta) };
 }
diff --git a/src/billing/proration.test.ts b/src/billing/proration.test.ts
--- a/src/billing/proration.test.ts
+++ b/src/billing/proration.test.ts
@@ -40,3 +40,15 @@ describe("changePlan", () => {
   test("same plan charges nothing", () => {
     expect(changePlan(sub, sub.plan, day(10))).toEqual({ charge: 0, credit: 0 });
   });
+
+  test("upgrade on day 12 of 30 charges 18 days", () => {
+    expect(changePlan(sub, pro, day(12)).charge).toBe(12.0);
+  });
+
+  test("downgrade leaves a credit", () => {
+    expect(changePlan(proSub, starter, day(20)).credit).toBe(3.33);
+  });
 });
diff --git a/migrations/0042_proration_credits.sql b/migrations/0042_proration_credits.sql
--- /dev/null
+++ b/migrations/0042_proration_credits.sql
@@ -0,0 +1,7 @@
+CREATE TABLE proration_credits (
+  id BIGSERIAL PRIMARY KEY,
+  subscription_id BIGINT NOT NULL REFERENCES subscriptions(id),
+  amount_cents INTEGER NOT NULL CHECK (amount_cents > 0),
+  applied_invoice_id BIGINT REFERENCES invoices(id),
+  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
+);
`;

const PATCHES = {
  site: SITE_PATCH,
  "site-needs-you": ROUNDING_PATCH,
};

/** The shown session's diff on a site scene; null on any other scene. */
export const sitePatch = (scene: string): string | null =>
  scene === "site" || scene === "site-needs-you" ? PATCHES[scene] : null;
