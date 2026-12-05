/**
 * `#review/site`: the marketing site's Review shot (`scripts/siteShots.ts`), on an invented
 * team: acme/billing-api #214 checked out on a laptop, ranked findings beside its diff.
 */
import {
  AgentSession,
  Capability,
  ReviewCheckout,
  ReviewCheckoutId,
  type ReviewSubject,
  RiskFinding,
  RiskFindingId,
  RiskSummaryId,
  SessionId,
  Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import { Data } from "effect";
import type { OpenPull } from "../../../../shared/api.ts";
import type {
  GitHubAccountsView,
  PullDetailView,
  PullListView,
  PullRowView,
} from "../../../../shared/github.ts";
import type { StoreApi } from "zustand/vanilla";
import { emptyHostModel, type HostModel } from "../../../store/hostModel.ts";
import type { AppState } from "../../../store/store.ts";
import { pullsStore } from "../../pulls/store.ts";
import { ACCOUNTS } from "../../pulls/preview/fixtures.ts";
import { siteHosts } from "../../session/preview/siteScene.ts";
import type { Summary } from "../../risk/model/summary.ts";

export const isSite = (scene: string) => scene === "site";

const Subjects = Data.taggedEnum<ReviewSubject>();

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const HEAD = "a3e19c07d2b4";

const BASE = "b7c41e05f9a1";

const REPO = { host: "github.com", owner: "acme", name: "billing-api" };

export const SITE_PULL: OpenPull = {
  repo: { owner: REPO.owner, name: REPO.name },
  number: 214,
  pullId: "PR_214",
};

const SITE_HOSTS = siteHosts(Capability.literals);

const workspace = (id: string, name: string, root = "/Users/sam/code") =>
  new Workspace({
    id: WorkspaceId.make(id),
    path: `${root}/${name}`,
    name,
    isGitRepo: true,
    worktreeRoot: `${root}/${name}.worktrees`,
    hidden: false,
    registeredAt: ago(60 * 24 * 30),
  });

const BILLING = workspace("w-billing-api", "billing-api");

const CHECKOUT = new ReviewCheckout({
  id: ReviewCheckoutId.make("rc-214"),
  workspaceId: BILLING.id,
  subject: Subjects.PullRequest({ pullRequest: { repo: REPO, number: 214 }, baseRef: "main" }),
  path: "/Users/sam/code/billing-api.worktrees/.review/pr-214",
  state: "ready",
  blocked: null,
  head: HEAD,
  mergeBase: BASE,
  latestHead: HEAD,
  latestBase: BASE,
  reviewedHead: null,
  reviewedMergeBase: null,
  openedAt: ago(30),
  updatedAt: ago(1),
});

/** "Agent sessions ready": a Codex session's last two Turns, not yet accepted. */
const WEBHOOKS = new AgentSession({
  id: SessionId.make("s-site-webhooks"),
  workspaceId: BILLING.id,
  harness: "codex",
  title: "Retry failed webhooks with backoff",
  cwd: BILLING.path,
  worktreeId: null,
  state: "idle",
  permissionMode: "auto-edits",
  model: "gpt-6.1-sol",
  effort: "high",
  parentSessionId: null,
  forkedFromTurnId: null,
  harnessCursor: null,
  turnCount: 3,
  contextUsage: null,
  lastError: null,
  acceptedThroughIndex: 0,
  createdAt: ago(300),
  updatedAt: ago(20),
});

const hostModel = (
  workspaces: ReadonlyArray<Workspace>,
  extra: Partial<Pick<HostModel, "sessions" | "reviewCheckouts">> = {}
): HostModel => ({
  ...emptyHostModel,
  synchronized: true,
  workspaces: new Map(workspaces.map((w) => [w.id, w])),
  ...extra,
});

const siteModels = () => ({
  local: hostModel(
    [workspace("w-acme-web", "acme-web"), BILLING, workspace("w-mobile-app", "mobile-app")],
    {
      sessions: new Map([
        [
          WEBHOOKS.id,
          { session: WEBHOOKS, pendingApprovals: [], lastTurnPreview: null, subagents: [] },
        ],
      ]),
      reviewCheckouts: new Map([[CHECKOUT.id, CHECKOUT]]),
    }
  ),
  "build-box": hostModel([workspace("w-data-pipeline", "data-pipeline", "/home/sam/src")]),
  "staging-vm": hostModel([workspace("w-infra", "infra", "/home/sam/src")]),
});

const ref = (name: string) => ({ hostKey: "local", workspaceId: `w-${name}` });

const pull = (
  seed: Pick<PullRowView, "number" | "title"> &
    Partial<PullRowView> & { readonly name: string; readonly by: string; readonly minutes: number }
): PullRowView => {
  const { name, by, minutes, ...rest } = seed;

  return {
    id: `PR_${seed.number}`,
    url: `https://github.com/acme/${name}/pull/${seed.number}`,
    repo: `acme/${name}`,
    isDraft: false,
    author: { login: by, avatarUrl: "" },
    headRefName: `${by}/branch`,
    headRefOid: HEAD,
    baseRefName: "main",
    additions: 10,
    deletions: 2,
    updatedAt: ago(minutes),
    reviewDecision: "review-required",
    viewerLatestReview: null,
    requestedReviewers: [],
    accountId: 1,
    workspaces: name === "infra" ? [] : [ref(name)],
    ...rest,
  };
};

const SITE_LIST: PullListView = {
  requested: [
    pull({
      number: 214,
      title: "Usage-based pricing tiers",
      name: "billing-api",
      by: "riley",
      minutes: 40,
      additions: 58,
      deletions: 3,
    }),
    pull({
      number: 87,
      title: "Show tax before payment",
      name: "acme-web",
      by: "avery",
      minutes: 150,
    }),
    pull({
      number: 1203,
      title: "Offline cart sync",
      name: "mobile-app",
      by: "morgan",
      minutes: 320,
      additions: 240,
      deletions: 31,
    }),
  ],
  mine: [
    pull({
      number: 209,
      title: "Retry failed webhooks with backoff",
      name: "billing-api",
      by: "sam",
      minutes: 60 * 5,
      isDraft: true,
      additions: 96,
      deletions: 8,
    }),
  ],
  other: [
    pull({
      number: 31,
      title: "Rotate the staging database password",
      name: "infra",
      by: "jordan",
      minutes: 60 * 30,
    }),
    pull({
      number: 212,
      title: "Bump the payments SDK to v18",
      name: "billing-api",
      by: "renovate",
      minutes: 60 * 52,
      additions: 14,
      deletions: 14,
    }),
  ],
  repos: [],
  updatedAt: Date.now() - 60_000,
  polling: "focused",
  throttledUntil: null,
  error: null,
  errorKind: null,
};

const firstAccount = ACCOUNTS.accounts[0];

const SITE_ACCOUNTS: GitHubAccountsView = {
  ...ACCOUNTS,
  accounts: firstAccount === undefined ? [] : [{ ...firstAccount, id: 1, login: "sam" }],
};

const file = (path: string, hunks: ReadonlyArray<string>, isNew = false) =>
  [
    `diff --git a/${path} b/${path}`,
    isNew ? "new file mode 100644" : "index 1111111..2222222 100644",
    isNew ? "--- /dev/null" : `--- a/${path}`,
    `+++ b/${path}`,
    ...hunks,
  ].join("\n");

export const SITE_PATCH = `${[
  file(
    "src/pricing/tiers.ts",
    [
      "@@ -0,0 +1,16 @@",
      '+import type { Plan } from "./plans.ts";',
      "+",
      "+export interface Tier {",
      "+  readonly upTo: number | null;",
      "+  readonly centsPerEvent: number;",
      "+}",
      "+",
      "+// Find the tier and multiply the events by its rate.",
      "+export function usageCharge(plan: Plan, events: number): number {",
      "+  const tier = plan.tiers.find((t) => t.upTo === null || events <= t.upTo);",
      "+  return events * (tier?.centsPerEvent ?? 0);",
      "+}",
      "+",
      "+export function tierOf(plan: Plan, events: number): Tier | undefined {",
      "+  return plan.tiers.find((t) => t.upTo === null || events <= t.upTo);",
      "+}",
    ],
    true
  ),
  file("src/pricing/plans.ts", [
    "@@ -4,6 +4,13 @@ export interface Plan {",
    "   readonly id: string;",
    "   readonly name: string;",
    "   readonly basePriceCents: number;",
    "+  readonly tiers: ReadonlyArray<Tier>;",
    " }",
    " ",
    "-export const PLANS: ReadonlyArray<Plan> = [STARTER, PRO];",
    "+export const PRO_TIERS: ReadonlyArray<Tier> = [",
    "+  { upTo: 10_000, centsPerEvent: 0.2 },",
    "+  { upTo: 100_000, centsPerEvent: 0.15 },",
    "+  { upTo: null, centsPerEvent: 0.1 },",
    "+];",
    "+",
    "+export const PLANS: ReadonlyArray<Plan> = [STARTER, { ...PRO, tiers: PRO_TIERS }];",
  ]),
  file(
    "src/pricing/tiers.test.ts",
    [
      "@@ -0,0 +1,13 @@",
      '+import { expect, test } from "bun:test";',
      '+import { PRO_TIERS } from "./plans.ts";',
      '+import { usageCharge } from "./tiers.ts";',
      "+",
      '+const pro = { id: "pro", name: "Pro", basePriceCents: 4900, tiers: PRO_TIERS };',
      "+",
      '+test("charges the first tier under 10,000 events", () => {',
      "+  expect(usageCharge(pro, 4_000)).toBe(800);",
      "+});",
      "+",
      '+test("charges the last tier above 100,000 events", () => {',
      "+  expect(usageCharge(pro, 250_000)).toBe(25_000);",
      "+});",
    ],
    true
  ),
  file("src/invoices/lines.ts", [
    "@@ -20,5 +20,8 @@ export function invoiceLines(sub: Subscription, usage: Usage): Line[] {",
    "   const lines: Line[] = [",
    "     { label: sub.plan.name, cents: sub.plan.basePriceCents },",
    "   ];",
    "+  if (usage.events > 0) {",
    "+    lines.push({ label: `${usage.events} events`, cents: usageCharge(sub.plan, usage.events) });",
    "+  }",
    "   return lines;",
    " }",
  ]),
  file("README.md", [
    "@@ -10,3 +10,4 @@",
    " ## Pricing",
    " ",
    "-Plans have a flat monthly price.",
    "+Plans have a flat monthly price. Pro adds usage in three tiers,",
    "+from src/pricing/tiers.ts.",
  ]),
  file("CHANGELOG.md", [
    "@@ -1,2 +1,3 @@",
    " # Changelog",
    "+- Pro plans bill usage in tiers.",
    " ",
  ]),
].join("\n")}\n`;

const FILES: ReadonlyArray<readonly [string, number, number, boolean, boolean]> = [
  ["src/pricing/tiers.ts", 16, 0, false, true],
  ["src/pricing/plans.ts", 7, 1, false, false],
  ["src/pricing/tiers.test.ts", 13, 0, false, true],
  ["src/invoices/lines.ts", 3, 0, false, false],
  ["README.md", 2, 1, true, false],
  ["CHANGELOG.md", 1, 0, true, false],
];

export const SITE_DETAIL: PullDetailView = {
  id: "PR_214",
  number: 214,
  title: "Usage-based pricing tiers",
  body: "",
  url: "https://github.com/acme/billing-api/pull/214",
  repo: "acme/billing-api",
  state: "open",
  isDraft: false,
  author: { login: "riley", avatarUrl: "" },
  viewerLogin: "sam",
  viewerCanApprove: true,
  headRefName: "riley/usage-tiers",
  headRefOid: HEAD,
  baseRefName: "main",
  baseRefOid: BASE,
  commits: 4,
  files: FILES.map(([path, additions, deletions, viewed, added]) => ({
    path,
    additions,
    deletions,
    changeType: added ? "ADDED" : "MODIFIED",
    viewed: viewed ? "viewed" : "unviewed",
  })),
  threads: [],
  pendingReview: null,
  accountId: 1,
};

const finding = (
  id: string,
  path: string,
  line: number,
  severity: RiskFinding["severity"],
  confidence: number,
  title: string,
  reason: string,
  ruleId: string | null = null
) =>
  new RiskFinding({
    id: RiskFindingId.make(id),
    identity: id,
    source: ruleId === null ? "agent" : "rule",
    ruleId,
    path,
    lines: { start: line, end: line, side: "new" },
    severity,
    confidence,
    title,
    reason,
    suggestion: null,
    status: "open",
    resolution: null,
  });

export const SITE_FINDINGS = [
  finding(
    "f-site-high",
    "src/pricing/tiers.ts",
    11,
    "high",
    0.88,
    "Crossing a tier reprices every earlier event",
    "usageCharge bills all of a month's events at the rate of the tier the total ends in, so a customer who passes 10,000 events pays less for the first 10,000. The pricing page promises graduated tiers."
  ),
  finding(
    "f-site-med",
    "src/pricing/tiers.test.ts",
    11,
    "medium",
    0.74,
    "No test covers usage at a tier edge",
    "Exactly 10,000 and 100,000 events are where the rate changes; neither is tested."
  ),
  finding(
    "f-site-rule",
    "src/pricing/plans.ts",
    11,
    "medium",
    0.66,
    "Tier prices kept in two places",
    "src/checkout/prices.ts keeps its own copy of the tiers.",
    "duplicate-table"
  ),
  finding("f-site-low", "src/pricing/tiers.ts", 8, "low", 0.31, "Comment restates the code", ""),
];

/** The Reviewer's completed summary of #214. */
export const siteSummary = (): Summary => ({
  id: RiskSummaryId.make("rs-214"),
  key: { repo: "acme/billing-api", mergeBase: BASE, head: HEAD, since: null },
  workspaceId: BILLING.id,
  subject: Subjects.PullRequest({ pullRequest: { repo: REPO, number: 214 }, baseRef: "main" }),
  checkoutId: null,
  status: "completed",
  layers: {
    rules: { status: "completed", note: null },
    agent: { status: "completed", note: null },
  },
  reviewer: {
    harness: "codex",
    model: "gpt-6.1-sol",
    effort: "high",
    sessionId: SessionId.make("s-reviewer"),
  },
  cost: { tokens: 96_300, costUsd: 0.22 },
  note: null,
  findings: SITE_FINDINGS,
  startedAt: ago(2),
  endedAt: ago(1),
});

/** The invented team's Hosts, Workspaces and pull requests in place of the shared fixtures'. */
export const setUpSite = (scene: string, store: StoreApi<AppState>) => {
  if (!isSite(scene)) return;
  store.setState({ hosts: SITE_HOSTS, hostModels: siteModels() });
  pullsStore.setState({ list: SITE_LIST, accounts: SITE_ACCOUNTS });
};
