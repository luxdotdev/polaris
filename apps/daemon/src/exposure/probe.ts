/**
 * The live probe: one unauthenticated GET per read route, sent through Requests (ADR 0098), so
 * every probe is in the Send Log with its Trace and an agent's probe passes the Origin Approval
 * gate. Writes are never probed.
 */
import {
  ExposureError,
  MAX_PROBE_ROUTES,
  RequestTarget,
  type ExposureRoute,
  type ExposureService,
  type RequestId,
  type RouteProbe,
  type Send,
  type SendAuthor,
} from "@polaris/protocol";
import { Clock, Duration, Effect, Option } from "effect";
import { OriginGrant } from "../requests/approvals/gate.ts";
import type { OriginApprovalRequired } from "../requests/approvals/service.ts";
import type { RequestSends } from "../requests/sendsService.ts";

/** How long one probe Send may take before its route reads `unreachable`. */
export const PROBE_SEND_TIMEOUT_MS = 5_000;

/** How long a whole probe may run; routes it didn't reach are `skipped`. */
export const PROBE_BUDGET_MS = 40_000;

const PROBE_CONCURRENCY = 4;

const READS = new Set(["GET", "HEAD", "*"]);

const SIGN_IN_PAGE = /login|log-in|sign-?in|signin|auth|sso|oauth/i;

export const routeKey = (route: Pick<ExposureRoute, "method" | "path">) =>
  `${route.method} ${route.path}`;

/** A concrete path: `:id`, `{id}`, `[id]`, `[...slug]` and `*` become `1`; regex suffixes go. */
export const samplePath = (path: string) =>
  path
    .replace(/:(\w+)(\([^)]*\))?[?*+]?/g, "1")
    .replace(/\{[^}]+\}/g, "1")
    .replace(/\[\[?\.{0,3}[^\]]+\]\]?/g, "1")
    .replace(/\*+/g, "1");

const header = (send: Send, name: string) =>
  send.responseHeaders.find((entry) => entry.name.toLowerCase() === name)?.value;

/** What one Send says about a route. */
export const classify = (send: Send, at: number): RouteProbe => {
  const base = { status: send.status ?? null, url: send.url, sendId: send.id, at };

  if (send.outcome === "denied")
    return {
      ...base,
      outcome: "denied",
      note: send.errorMessage ?? "The Origin Approval was denied.",
    };

  const status = send.status;

  if (status === undefined)
    return {
      ...base,
      outcome: "unreachable",
      note: send.errorMessage ?? `No answer (${send.outcome}).`,
    };

  if (status === 401 || status === 403) return { ...base, outcome: "sign-in" };

  if (status >= 300 && status < 400) {
    const location = header(send, "location") ?? "";

    return SIGN_IN_PAGE.test(location)
      ? { ...base, outcome: "sign-in", note: `Redirects to ${location}` }
      : { ...base, outcome: "open", note: `Redirects to ${location || "nowhere"}` };
  }

  if (status >= 200 && status < 300) return { ...base, outcome: "open" };

  return status === 404 || status === 405
    ? { ...base, outcome: "not-found" }
    : { ...base, outcome: "error" };
};

/** Who probes: the user from the view, or an agent in its working Turn (with any grant it waited on). */
export type ProbeAuthor =
  | Extract<SendAuthor, { kind: "user" }>
  | (Extract<SendAuthor, { kind: "agent" }> & { readonly grant: RequestId | null });

export interface ProbeReport {
  readonly results: ReadonlyMap<string, RouteProbe>;
  /** The Origin Approval an agent's probe waits on; the rest of its routes read `awaiting-approval`. */
  readonly approval: OriginApprovalRequired | null;
}

export interface ProbeDeps {
  readonly sends: RequestSends["Service"];
  /** Whether the user may send to this origin unasked: Local, or a remembered Origin Approval. */
  readonly userMay: (origin: string) => Effect.Effect<boolean>;
  readonly budgetMs?: number;
}

const skipped = (url: string, at: number, note: string): RouteProbe => ({
  outcome: "skipped",
  status: null,
  url,
  sendId: null,
  note,
  at,
});

const awaiting = (url: string, at: number, note: string): RouteProbe => ({
  outcome: "awaiting-approval",
  status: null,
  url,
  sendId: null,
  note,
  at,
});

const NOT_APPROVED =
  "This origin is remote and has no remembered Origin Approval, so nothing was sent. Ask an agent to probe it with the exposure tool, then approve the origin.";

const target = (url: string) =>
  RequestTarget.cases.Inline.make({ request: { method: "GET", url, headers: [] } });

const asSend = (by: ProbeAuthor): SendAuthor =>
  by.kind === "agent" ? { kind: "agent", sessionId: by.sessionId, turn: by.turn } : by;

/** A Send's answer, a timeout (undefined) or a Requests failure, as the route's probe. */
const outcomeOf = (
  sent: Send | { readonly failed: string } | undefined,
  url: string,
  at: number,
  approval: OriginApprovalRequired | null
): RouteProbe => {
  if (sent === undefined && approval !== null)
    return awaiting(url, at, `Waiting on the Origin Approval for ${approval.origin}.`);

  if (sent === undefined)
    return {
      ...skipped(url, at, `No answer within ${PROBE_SEND_TIMEOUT_MS / 1000} s.`),
      outcome: "unreachable",
    };

  return "failed" in sent
    ? { ...skipped(url, at, sent.failed), outcome: "error" }
    : classify(sent, at);
};

/** Probes the Service's read routes at its origin; see the module comment for what is sent. */
export const probeService = Effect.fn("Exposure.probe")(function* (
  deps: ProbeDeps,
  checkout: string,
  service: ExposureService,
  by: ProbeAuthor,
  environment?: string
) {
  const origin = service.origin;

  if (origin === null)
    return yield* new ExposureError({
      code: "E-NO-ORIGIN",
      message: `Polaris doesn't know where ${service.name} answers.`,
      fix: `Set ${service.originVariable} in an environment of http-client.env.json, e.g. { "local": { "${service.originVariable}": "http://localhost:3000" } }.`,
    });

  const started = yield* Clock.currentTimeMillis;
  const results = new Map<string, RouteProbe>();
  const inEnvironment = environment === undefined ? {} : { environment };
  const urlOf = (route: ExposureRoute) => `${origin}${samplePath(route.path)}`;
  const reads = service.routes.filter((route) => READS.has(route.method));

  for (const route of service.routes)
    if (!READS.has(route.method))
      results.set(routeKey(route), skipped(urlOf(route), started, "Writes aren't probed."));

  for (const route of reads.slice(MAX_PROBE_ROUTES))
    results.set(
      routeKey(route),
      skipped(urlOf(route), started, `Only the first ${MAX_PROBE_ROUTES} read routes are probed.`)
    );

  const planned = reads.slice(0, MAX_PROBE_ROUTES);

  if (by.kind === "user" && !(yield* deps.userMay(origin))) {
    for (const route of planned)
      results.set(routeKey(route), awaiting(urlOf(route), started, NOT_APPROVED));

    return { results, approval: null } satisfies ProbeReport;
  }

  let approval: OriginApprovalRequired | null = null;
  const deadline = started + (deps.budgetMs ?? PROBE_BUDGET_MS);
  const grant = by.kind === "agent" ? by.grant : null;

  const one = Effect.fnUntraced(function* (route: ExposureRoute) {
    const url = urlOf(route);
    const now = yield* Clock.currentTimeMillis;

    if (approval !== null)
      return results.set(
        routeKey(route),
        awaiting(url, now, `Waiting on the Origin Approval for ${approval.origin}.`)
      );

    if (now > deadline)
      return results.set(
        routeKey(route),
        skipped(url, now, "The probe ran out of time; probe again.")
      );

    const sent = yield* deps.sends
      .send({ checkout, target: target(url), by: asSend(by), ...inEnvironment })
      .pipe(
        Effect.provideService(OriginGrant, grant),
        Effect.timeoutOption(Duration.millis(PROBE_SEND_TIMEOUT_MS)),
        Effect.map(Option.getOrUndefined),
        Effect.catchTag("OriginApprovalRequired", (required) =>
          Effect.sync(() => {
            approval ??= required;

            return undefined;
          })
        ),
        Effect.catchTag("RequestsError", (error) =>
          Effect.succeed({ failed: error.message } as const)
        )
      );

    const at = yield* Clock.currentTimeMillis;

    return results.set(routeKey(route), outcomeOf(sent, url, at, approval));
  });

  yield* Effect.forEach(planned, one, { concurrency: PROBE_CONCURRENCY, discard: true });

  return { results, approval } satisfies ProbeReport;
});
