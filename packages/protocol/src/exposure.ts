/**
 * Exposure (ENG-1091, capability `exposure`): each Service of an Agent Session's checkout, the
 * routes its code declares and whether each needs sign-in, and the live probe that confirms it
 * by sending through Requests (ADR 0098). Times are epoch milliseconds.
 */
import { Schema } from "effect";
import { Rpc, RpcGroup } from "effect/rpc";
import { ScrubbedText } from "./dataValues.ts";
import { Unsupported } from "./errors.ts";
import { SessionId } from "./ids.ts";

export const EXPOSURE_CAPABILITY = "exposure";

/** The most routes one Service reports; `incomplete` says when there were more. */
export const MAX_SERVICE_ROUTES = 500;

/** The most routes one probe sends to, so a probe never floods a Service. */
export const MAX_PROBE_ROUTES = 50;

const Name = Schema.String.check(Schema.isMinLength(1));

const Line = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1));

/** A place in the checkout: a checkout-relative path and a 1-based line. */
export const SourceLocation = Schema.Struct({ file: Name, line: Line });

export type SourceLocation = typeof SourceLocation.Type;

/** The frameworks Exposure recognises; `docker` is a Dockerfile, with or without a framework. */
export const ServiceFramework = Schema.Literals([
  "next",
  "hono",
  "express",
  "effect",
  "fastify",
  "koa",
  "nest",
  "docker",
]);

export type ServiceFramework = typeof ServiceFramework.Type;

/** `web`: pages a browser loads; `api`: an HTTP API; `worker`: deployed but serves no HTTP. */
export const ServiceKind = Schema.Literals(["web", "api", "worker"]);

export type ServiceKind = typeof ServiceKind.Type;

/**
 * What the code implies about sign-in: `required` when a guard or middleware checks it before
 * the handler, `public` when nothing does, `unclear` when the handler reads a session but the
 * code doesn't show it refusing without one.
 */
export const SignIn = Schema.Literals(["required", "public", "unclear"]);

export type SignIn = typeof SignIn.Type;

/**
 * One probe's answer for a route. `open`: 2xx without signing in; `sign-in`: 401, 403 or a
 * redirect to a sign-in page; `not-found`, `error` (5xx or another status), `unreachable` (no
 * answer); `awaiting-approval` and `denied`: the Origin Approval held or refused the Send;
 * `skipped`: not sent (writes are never probed).
 */
export const ProbeOutcome = Schema.Literals([
  "open",
  "sign-in",
  "not-found",
  "error",
  "unreachable",
  "awaiting-approval",
  "denied",
  "skipped",
]);

export type ProbeOutcome = typeof ProbeOutcome.Type;

export const RouteProbe = Schema.Struct({
  outcome: ProbeOutcome,
  status: Schema.NullOr(Schema.Int),
  /** The URL sent to (or that would have been), path parameters filled in. */
  url: Schema.String,
  /** The Send in the Send Log, when one went out. */
  sendId: Schema.NullOr(Schema.String),
  note: Schema.optionalKey(ScrubbedText),
  at: Schema.Number,
});

export type RouteProbe = typeof RouteProbe.Type;

export const ExposureRoute = Schema.Struct({
  /** An HTTP method in upper case, or `*` for any. */
  method: Name,
  /** The path as the framework writes it: `:id`, `[id]` and `*` stay as written. */
  path: Name,
  signIn: SignIn,
  /** Why: the guard or middleware and where it is, or what was looked for and not found. */
  reason: Schema.String,
  handler: SourceLocation,
  probe: Schema.NullOr(RouteProbe),
});

export type ExposureRoute = typeof ExposureRoute.Type;

/**
 * Where a Service's origin came from: its `<name>.origin` variable in the Requests environment
 * (`http-client.env.json`), or `http://localhost:<port>` from its scripts, code or Dockerfile.
 */
export const OriginSource = Schema.Literals(["environment", "inferred"]);

export type OriginSource = typeof OriginSource.Type;

/**
 * Why a Service's routes may be incomplete: more routes than reported (`routes`), the router
 * walk ran out of steps (`walk`), more source files than were read (`sources`), the checkout
 * listing stopped before all its files (`listing`), the scan's byte budget ran out before all
 * its code was read (`bytes`), or reading its code ran past its deadline (`timeout`), past its
 * memory cap (`memory`), or failed (`failed`).
 */
export const ScanLimit = Schema.Literals([
  "routes",
  "walk",
  "sources",
  "listing",
  "bytes",
  "timeout",
  "memory",
  "failed",
]);

export type ScanLimit = typeof ScanLimit.Type;

export const ExposureService = Schema.Struct({
  /** Its folder relative to the checkout (`.` for the root); unique in a snapshot. */
  id: Name,
  name: Name,
  kind: ServiceKind,
  frameworks: Schema.Array(ServiceFramework),
  /** The checkout-relative Dockerfile that deploys it, if any. */
  dockerfile: Schema.NullOr(Schema.String),
  /** Where probes go: an origin, or a base URL with a path when the environment sets one. */
  origin: Schema.NullOr(Schema.String),
  originSource: Schema.NullOr(OriginSource),
  /** The Requests variable that sets its origin, e.g. `api.origin`. */
  originVariable: Name,
  routes: Schema.Array(ExposureRoute).check(Schema.isMaxLength(MAX_SERVICE_ROUTES)),
  /** Empty when every route the scan understands is here. */
  incomplete: Schema.Array(ScanLimit),
  /** When the last probe of this Service finished. */
  probedAt: Schema.NullOr(Schema.Number),
});

export type ExposureService = typeof ExposureService.Type;

export const ExposureSnapshot = Schema.Struct({
  services: Schema.Array(ExposureService),
  /** The scan stopped early (files listed or bytes read), so Services may be missing. */
  listingTruncated: Schema.Boolean,
  scannedAt: Schema.Number,
});

export type ExposureSnapshot = typeof ExposureSnapshot.Type;

export const ExposureErrorCode = Schema.Literals([
  "E-INPUT",
  "E-NOT-FOUND",
  "E-NO-ORIGIN",
  "E-EXPOSURE-UNAVAILABLE",
]);

export class ExposureError extends Schema.TaggedError<ExposureError>()("ExposureError", {
  code: ExposureErrorCode,
  message: ScrubbedText,
  fix: ScrubbedText,
}) {}

const Errors = Schema.Union([ExposureError, Unsupported]);

/** A Requests environment (`http-client.env.json`) whose `<name>.origin` variables set origins. */
const InEnvironment = { environment: Schema.optionalKey(Name) };

/** The checkout's Services now, then again after its code, env files or a probe changes them. */
export const WatchExposure = Rpc.make("exposure.watch", {
  payload: { sessionId: SessionId, ...InEnvironment },
  success: ExposureSnapshot,
  error: Errors,
  stream: true,
});

/**
 * Probes one Service's read routes without credentials, from the Host, as the user's Sends:
 * like any Send the user makes, never held for an Origin Approval (only agents' probes are).
 */
export const ProbeExposure = Rpc.make("exposure.probe", {
  payload: { sessionId: SessionId, service: Name, ...InEnvironment },
  success: ExposureService,
  error: Errors,
});

export const ExposureRpcs = RpcGroup.make(WatchExposure, ProbeExposure);

export const EXPOSURE_RPC_TAGS = [
  "exposure.watch",
  "exposure.probe",
] as const satisfies ReadonlyArray<RpcGroup.Rpcs<typeof ExposureRpcs>["_tag"]>;
