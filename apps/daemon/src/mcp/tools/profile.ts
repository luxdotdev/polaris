import {
  ProfileId,
  type Profile,
  type ProfileDetail,
  ProfileError,
  type SessionId,
  type TraceSummary,
} from "@polaris/protocol";
import { Effect, Result, Schema } from "effect";
import { decodeToolInput } from "../inputIssues.ts";
import type { SessionTools } from "../sessions/index.ts";
import { LATE_ATTACH_LIMIT, type Profiles } from "../../traces/profiles/index.ts";
import { jsonSchema, type BoundTool, type McpToolResult } from "./shared.ts";
import { idempotency, RequestId, type Idempotency } from "./idempotency.ts";
import { duration, inline, TRACE_CAP } from "./traceFormat.ts";
import { profileMetadata, profileSummary } from "./profileSummary.ts";

export class ProfileRefusal extends Schema.TaggedError<ProfileRefusal>()("ProfileRefusal", {
  code: Schema.Literals(["E-DEVELOPER-MODE", "E-SWEEP-INDEPENDENT"]),
  message: Schema.String,
  fix: Schema.String,
}) {}

export interface ProfileRead {
  readonly detail: ProfileDetail;
  /** Durable Daemon-side self-profile origin (`self.marker`), not wire fields. */
  readonly self: boolean;
}

export interface ProfileSessionTools extends Pick<Profiles["Service"], "capture" | "restart"> {
  readonly get: (
    sessionId: SessionId,
    id: ProfileId
  ) => Effect.Effect<ProfileRead, ProfileError | ProfileRefusal>;
  readonly attach?: Profiles["Service"]["attach"];
  readonly self?: (
    sessionId: SessionId,
    seconds?: number
  ) => Effect.Effect<Profile, ProfileError | ProfileRefusal>;
  readonly selfGate?: (sessionId: SessionId) => Effect.Effect<void, ProfileError | ProfileRefusal>;
  readonly overlapping: (
    session: SessionId,
    profile: Profile
  ) => Effect.Effect<{ traces: ReadonlyArray<TraceSummary>; total: number }, ProfileError>;
}

export const ProfileInput = Schema.Struct({
  requestId: Schema.optionalKey(RequestId),
  command: Schema.optionalKey(
    Schema.Array(Schema.String.check(Schema.isMaxLength(8192)))
      .check(Schema.isMinLength(1), Schema.isMaxLength(128))
      .annotate({
        description:
          "A Node or Bun command as an argv array, run in this checkout under a private in-process profiler (no network port).",
      })
  ),
  attach: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        "The pid of a registered Node process to attach to; the user approves first. It can miss loops optimised before it, so prefer process or command for those.",
    })
  ),
  self: Schema.optionalKey(
    Schema.Literal(true).annotate({
      description: "Profile this running Daemon in-process.",
    })
  ),
  seconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 })).annotate({
      description:
        "Seconds to record, default 5: 1 to 30 with attach, 1 to 10 with self. After a self recording, the next one waits a minute.",
    })
  ),
  process: Schema.optionalKey(
    Schema.Int.check(Schema.isGreaterThanOrEqualTo(1)).annotate({
      description:
        "The pid (a profile result's header shows it) of a process Polaris's Profiles service launched, to restart under the profiler. Ask the user before restarting one they started.",
    })
  ),
  id: Schema.optionalKey(
    ProfileId.annotate({ description: "A recording's id, to read it again." })
  ),
  waitSeconds: Schema.optionalKey(
    Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 120 })).annotate({
      description:
        "Seconds to wait for the recording: 1 to 120, default 30; the command keeps running.",
    })
  ),
});

const failure = (code: string, message: string, fix: string): McpToolResult => ({
  isError: true,
  content: [{ type: "text", text: `${code}: ${message}\nFix: ${fix}`.slice(0, TRACE_CAP) }],
  structuredContent: { code, message, fix },
});

/** In-project frames lead each ranking; the protocol function table and indices are unchanged. */
const boundedSection = <A>(
  title: string,
  values: ReadonlyArray<A>,
  render: (value: A, index: number) => string,
  budget: number
) => {
  const lines = [title];
  let count = 0;
  let length = title.length;

  const note = (omitted: number) =>
    `\n… ${omitted} lines omitted; open the full recording in Traces (⌘5).`;

  for (const value of values) {
    const line = render(value, count);

    if (length + line.length + 1 + note(values.length - count).length > budget) break;
    lines.push(line);
    length += line.length + 1;
    count++;
  }

  return lines.join("\n") + (count < values.length ? note(values.length - count) : "");
};

export const profileView = (
  detail: ProfileDetail,
  overlap: { traces: ReadonlyArray<TraceSummary>; total: number }
): string => {
  const { profile, hotFunctions, hotPath } = detail;
  const header = `${profile.status} · ${profile.runtime} · ${duration(profile.durationMs)} · profile ${profile.id} · pid ${profile.pid}${profile.cwd === undefined ? "" : `\nDirectory: ${inline(profile.cwd)}`}\nArtifact: ${inline(profile.path ?? "none")}\nLabels over 256 characters are clipped; open the full recording in Traces (⌘5) for full details.${profile.origin === "attach" && profile.runtime === "node" ? `\n${LATE_ATTACH_LIMIT}` : ""}`;

  const location = (f: ProfileDetail["hotFunctions"][number]) =>
    `${inline(f.name).slice(0, 256)}${f.file === null ? "" : `  ${inline(f.file).slice(0, 256)}${f.line === null ? "" : `:${f.line}`}`}`;

  const inProject = (f: ProfileDetail["hotFunctions"][number]) =>
    f.file !== null &&
    !/^(?:\/|[A-Za-z]:|node:|bun:|https?:|\.\.)/.test(f.file) &&
    !/(?:^|\/)node_modules\//.test(f.file);

  const budget = Math.floor((TRACE_CAP - header.length - 4) / 4);
  const sections = [header];

  for (const mode of ["selfMs", "totalMs"] as const) {
    const ranked = [...hotFunctions].sort(
      (a, b) => Number(inProject(b)) - Number(inProject(a)) || b[mode] - a[mode]
    );

    sections.push(
      boundedSection(
        mode === "selfMs" ? "Hot functions · self time" : "Hot functions · total time",
        ranked,
        (f) => `${duration(f.selfMs)} self  ${duration(f.totalMs)} total  ${location(f)}`,
        budget
      )
    );
  }

  sections.push(
    boundedSection(
      "Hot path",
      hotPath,
      (i, depth) => `${"  ".repeat(Math.min(depth, 20))}${location(hotFunctions[i]!)}`,
      budget
    )
  );
  sections.push(
    boundedSection(
      `Overlapping traces · ${overlap.traces.length} retained of ${overlap.total} (at most 200)`,
      overlap.traces,
      (t) =>
        `${t.id.slice(0, 8)}  ${inline(t.root).slice(0, 256)}  ${inline(t.service).slice(0, 256)}  ${duration(t.durationMs)}`,
      budget
    )
  );

  return sections.join("\n").slice(0, TRACE_CAP);
};

type ProfileInput = Omit<typeof ProfileInput.Type, "requestId">;

const validSelector = (value: ProfileInput) =>
  [value.command, value.process, value.attach, value.self, value.id].filter((v) => v !== undefined)
    .length === 1 &&
  (value.waitSeconds === undefined || value.command !== undefined) &&
  (value.seconds === undefined || value.attach !== undefined || value.self !== undefined);

const selfUnavailable = () =>
  new ProfileError({
    code: "E-PROFILE-UNAVAILABLE",
    message: "Daemon self-profiling is unavailable.",
    fix: "Check Traces (⌘5) on the host and retry.",
  });

const verifySelf = (profiles: ProfileSessionTools, sessionId: SessionId) =>
  profiles.selfGate === undefined ? Effect.fail(selfUnavailable()) : profiles.selfGate(sessionId);

const recordingFor = Effect.fnUntraced(function* (
  profiles: ProfileSessionTools,
  sessionId: SessionId,
  value: ProfileInput
): Effect.fn.Return<
  { profile: Profile; retained?: ProfileRead; self: boolean },
  ProfileError | ProfileRefusal
> {
  if (value.id !== undefined) {
    const retained = yield* profiles.get(sessionId, value.id);

    return { profile: retained.detail.profile, retained, self: retained.self };
  }

  if (value.self === true) {
    if (!profiles.self) return yield* selfUnavailable();

    return { profile: yield* profiles.self(sessionId, value.seconds), self: true };
  }

  if (value.attach !== undefined) {
    if (!profiles.attach)
      return yield* new ProfileError({
        code: "E-PROFILE-UNAVAILABLE",
        message: "Inspector profiling is unavailable.",
        fix: "Use Restart with profiling instead.",
      });

    return {
      profile: yield* profiles.attach(sessionId, value.attach, value.seconds),
      self: false,
    };
  }

  if (value.process !== undefined)
    return { profile: yield* profiles.restart(sessionId, value.process), self: false };

  return {
    profile: yield* profiles.capture(sessionId, value.command!, value.waitSeconds),
    self: false,
  };
});

/**
 * Any recording returned ran its command, `failed` included (no valid artifact after the run), so a
 * retry under the same requestId gets it; failures before launch fail the effect and stay retryable.
 */
const launched = () => true;

const incompleteProfileResult = (profile: Profile): McpToolResult => ({
  content: [
    {
      type: "text",
      text: `${profile.status} · ${profile.runtime} · profile ${profile.id} · pid ${profile.pid}${profile.cwd === undefined ? "" : `\nDirectory: ${inline(profile.cwd)}`}\n${profile.status === "recording" ? `Still recording pid ${profile.pid}; the artifact finalizes when it exits. Call profile {"id": "${profile.id}"} after the command exits.` : "No valid artifact was produced. Run a shorter Node or Bun command and retry."}`,
    },
  ],
  structuredContent: { profile: profileMetadata(profile) },
});

const executeProfile = Effect.fnUntraced(function* (
  profiles: ProfileSessionTools,
  sessionId: SessionId,
  ids: Idempotency,
  requestId: typeof RequestId.Type | undefined,
  value: ProfileInput
): Effect.fn.Return<McpToolResult, ProfileError | ProfileRefusal> {
  if (value.self === true) yield* verifySelf(profiles, sessionId);
  const record = recordingFor(profiles, sessionId, value);

  // A retry with the same requestId joins or returns the first recording; reads need no key.
  const {
    profile,
    retained,
    self: recordedSelf,
  } = requestId === undefined || value.id !== undefined
    ? yield* record
    : yield* ids.once(ids.begin(sessionId, "profile", requestId, value).id, record, launched);

  if (profile.status !== "completed") {
    if (recordedSelf) yield* verifySelf(profiles, sessionId);

    return incompleteProfileResult(profile);
  }

  const loaded = retained ?? (yield* profiles.get(sessionId, profile.id));
  const isSelf = recordedSelf || loaded.self;
  const overlap = yield* profiles.overlapping(sessionId, profile);

  const result: McpToolResult = {
    content: [{ type: "text", text: profileView(loaded.detail, overlap) }],
    structuredContent: profileSummary(loaded.detail, overlap),
  };

  if (isSelf) yield* verifySelf(profiles, sessionId);

  return result;
});

export const profileTool = (
  sessionId: SessionId,
  sessions: SessionTools,
  ids: Idempotency = idempotency()
): BoundTool => ({
  name: "profile",
  description:
    "Profile CPU time: run a Node or Bun command, restart a process Polaris launched, attach to a registered Node process, read a recording by id, or, with Developer Mode on in the Polaris Workspace, profile this Daemon itself. Give exactly one of command, process, attach, self or id. Returns hot functions, the hot path and overlapping traces once the recording completes. Unregistered processes are refused.",
  inputSchema: jsonSchema(ProfileInput),
  annotations: { readOnlyHint: false },
  call: (input, signal) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const decoded = decodeToolInput("profile", ProfileInput, input);

        if (Result.isFailure(decoded))
          return failure(
            "E-INPUT",
            decoded.failure.message,
            `${decoded.failure.fix} Use exactly one of command, process, attach, self or id.`
          );
        const { requestId, ...value } = decoded.success;

        if (!validSelector(value))
          return failure(
            "E-INPUT",
            "Invalid profile selector.",
            "Use exactly one of command, process, attach, self or id; waitSeconds applies only to command and seconds only to attach or self."
          );

        if (sessions.profiles === undefined)
          return failure(
            "E-PROFILE-UNAVAILABLE",
            "Profiles isn't connected on this host.",
            "Check Traces (⌘5) on the host and retry."
          );

        return yield* executeProfile(sessions.profiles, sessionId, ids, requestId, value);
      }).pipe(
        Effect.catchTags({
          ProfileError: (e) => Effect.succeed(failure(e.code, e.message, e.fix)),
          ProfileRefusal: (e) => Effect.succeed(failure(e.code, e.message, e.fix)),
        })
      ),
      { signal }
    ),
});
