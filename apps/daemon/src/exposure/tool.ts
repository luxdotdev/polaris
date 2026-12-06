/** The `exposure` MCP tool (ENG-1091): the Exposure view's feed as text, and its live probe. */
import {
  MAX_SERVICE_ROUTES,
  type ExposureRoute,
  type ExposureService,
  type ScanLimit,
  type SessionId,
} from "@polaris/protocol";
import { Effect, Schema } from "effect";
import { sessionTool, text } from "../mcp/tools/session.ts";
import { rejection, type BoundTool } from "../mcp/tools/shared.ts";
import type { ExposureSessionTools } from "./agent.ts";
import { EXTRACT_DEADLINE_MS, MAX_CHILD_BYTES } from "./scan/extractor.ts";
import { MAX_SERVICE_SOURCES } from "./scan/index.ts";
import { MAX_SCANNED_FILES } from "./scan/walk.ts";

const DESCRIPTION = [
  "See what anyone can reach without signing in, per Service of your checkout (each separately deployed part: an API, a web front end, a worker).",
  "Each route lists its method and path, whether the code requires sign-in (required, public or unclear, with the guard or check behind it) and its handler as file:line.",
  'Pass service (its id, e.g. "apps/api") to read one Service; add probe: true to send one unauthenticated GET to each of its read routes at its origin (writes are never probed) and record what came back: open, sign-in, not-found, error, unreachable.',
  "Probes go through Requests, so each is in the Send Log with its trace. Local servers are probed directly; a remote origin needs the user's approval: a pending result means call again after they answer.",
  "A Service's origin is its <name>.origin variable (e.g. api.origin) in the Requests environment you pass as environment (http-client.env.json); without one it's inferred as http://localhost:<port>.",
].join(" ");

const Input = Schema.Struct({
  service: Schema.optionalKey(Schema.NonEmptyString),
  probe: Schema.optionalKey(Schema.Boolean),
  environment: Schema.optionalKey(Schema.NonEmptyString),
});

const probeLine = (route: ExposureRoute) => {
  const probe = route.probe;

  if (probe === null) return "";
  const status = probe.status === null ? "" : ` ${probe.status}`;

  return ` · probe ${probe.outcome}${status}${probe.note === undefined || probe.note === "" ? "" : ` (${probe.note})`}`;
};

const routeLine = (route: ExposureRoute) =>
  `  ${route.method} ${route.path} · ${route.signIn} · ${route.handler.file}:${route.handler.line} · ${route.reason}${probeLine(route)}`;

/** Where the origin came from: its environment variable, or inferred from the code. */
const originNote = (service: ExposureService) => {
  if (service.originSource === null) return "";

  return ` (${service.originSource === "environment" ? service.originVariable : "inferred"})`;
};

const LIMITS: Readonly<Record<ScanLimit, string>> = {
  routes: `more than ${MAX_SERVICE_ROUTES} routes`,
  walk: "the router walk ran out of steps",
  sources: `more than ${MAX_SERVICE_SOURCES} source files`,
  listing: "the checkout listing stopped first",
  bytes: "the scan's read budget ran out first",
  timeout: `reading its code ran out of time (${EXTRACT_DEADLINE_MS / 1000} s per service)`,
  memory: `reading its code needed over ${MAX_CHILD_BYTES / 1024 / 1024} MiB`,
  failed: "reading its code failed",
};

const ORDER: Readonly<Record<ExposureRoute["signIn"], number>> = {
  public: 0,
  unclear: 1,
  required: 2,
};

/** Public and unclear routes first: they are what a reader of exposure is looking for. */
const ranked = (routes: ReadonlyArray<ExposureRoute>) =>
  routes
    .map((route, index) => ({ route, index }))
    .sort((a, b) => ORDER[a.route.signIn] - ORDER[b.route.signIn] || a.index - b.index)
    .map(({ route }) => route);

interface Line {
  readonly text: string;
  /** Whether the line is one route. */
  readonly route: boolean;
}

const plain = (text: string): Line => ({ text, route: false });

const serviceLines = (service: ExposureService): ReadonlyArray<Line> => [
  plain(
    `${service.id} (${service.name}) · ${service.kind} · ${service.frameworks.join(", ") || "no framework"} · origin ${service.origin ?? "unknown"}${originNote(service)}${service.probedAt === null ? "" : ` · probed ${new Date(service.probedAt).toISOString()}`}`
  ),
  ...(service.routes.length === 0
    ? [plain("  no routes found")]
    : ranked(service.routes).map((route) => ({ text: routeLine(route), route: true }))),
  ...(service.incomplete.length === 0
    ? []
    : [
        plain(
          `  (routes may be missing: ${service.incomplete.map((limit) => LIMITS[limit]).join("; ")})`
        ),
      ]),
];

/** The polaris MCP's text budget; each line past it is dropped whole. */
export const EXPOSURE_CAP = 16_000;

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** "3 Services · 41 routes · 9 public, 4 unclear" */
const summary = (services: ReadonlyArray<ExposureService>) => {
  const routes = services.flatMap((service) => service.routes);

  const count = (signIn: ExposureRoute["signIn"]) =>
    routes.filter((route) => route.signIn === signIn).length;

  return `${plural(services.length, "Service")} · ${plural(routes.length, "route")} · ${count("public")} public, ${count("unclear")} unclear`;
};

/** Lines up to the cap, then how many routes it left out and how to read them. */
const capped = (lines: ReadonlyArray<Line>, next: string) => {
  const routes = lines.filter((line) => line.route).length;
  const kept: string[] = [];
  let length = 0;
  let shown = 0;
  const notice = (left: number) => `${left} routes not shown; ${next}`;

  for (const line of lines) {
    if (length + line.text.length + 1 + notice(routes).length > EXPOSURE_CAP) break;
    kept.push(line.text);
    length += line.text.length + 1;

    if (line.route) shown++;
  }

  return kept.length === lines.length ? kept : [...kept, notice(routes - shown)];
};

/** The snapshot as text: a summary, a warning when the listing stopped, then each Service. */
export const exposureText = (
  services: ReadonlyArray<ExposureService>,
  listingTruncated: boolean,
  next = "pass service to read one."
) =>
  capped(
    [
      plain(summary(services)),
      ...(listingTruncated
        ? [
            plain(
              `Warning: the checkout has more than ${MAX_SCANNED_FILES} files; the scan stopped there, so Services and routes past them may be missing.`
            ),
          ]
        : []),
      ...(services.length === 0
        ? [plain("No Services found: no package with a server framework and no Dockerfile.")]
        : services.flatMap(serviceLines)),
    ],
    next
  );

const failed = (error: { readonly code: string; readonly message: string; readonly fix: string }) =>
  rejection(error.code, error.message, error.fix);

/** Reads `sessions.exposure` per call: the Daemon attaches it after the catalog is built. */
export const exposureTool = (
  caller: SessionId,
  sessions: { readonly exposure?: ExposureSessionTools }
): BoundTool => ({
  ...sessionTool("exposure", DESCRIPTION, Input, (input) =>
    Effect.gen(function* () {
      const tools = sessions.exposure;

      if (tools === undefined)
        return yield* rejection(
          "E-NOT-READY",
          "Exposure isn't running on this Host",
          "Read the routes from the code for now, or ask the user to update Polaris."
        );

      if (input.probe === true) {
        if (input.service === undefined)
          return yield* rejection(
            "E-INPUT",
            "probe needs a service",
            'Call exposure with { "service": "apps/api", "probe": true }.'
          );

        const answer = yield* tools
          .probe(caller, input.service, input.environment)
          .pipe(Effect.mapError(failed));

        if (answer.kind === "pending")
          return {
            ...text([
              `Waiting for the user to approve sending to ${answer.origin} in this conversation; call exposure again with the same input after they answer.`,
            ]),
            structuredContent: {
              pending: true,
              approvalId: answer.approvalId,
              origin: answer.origin,
            },
          };

        return text(
          exposureText([answer.result.service], false, "routes that require sign-in are last.")
        );
      }

      const snapshot = yield* tools.read(caller, input.environment).pipe(Effect.mapError(failed));

      const services =
        input.service === undefined
          ? snapshot.services
          : snapshot.services.filter((service) => service.id === input.service);

      if (input.service !== undefined && services.length === 0)
        return yield* rejection(
          "E-NOT-FOUND",
          `No Service "${input.service}"`,
          `Use one of: ${snapshot.services.map((service) => service.id).join(", ") || "(none found)"}.`
        );

      return text(
        exposureText(
          services,
          snapshot.listingTruncated,
          input.service === undefined
            ? "pass service to read one."
            : "routes that require sign-in are last."
        )
      );
    })
  ),
  annotations: { readOnlyHint: false, openWorldHint: true },
});
