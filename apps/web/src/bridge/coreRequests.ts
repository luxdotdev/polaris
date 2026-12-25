/**
 * Core Daemon-forwarded request handlers for the Web App Relay bridge: dispatch, files, git,
 * harnesses, sessions, review, constellations, host resources, attachments and usage.
 */
import {
  type ConstellationStats,
  DEFAULT_PERMISSION_MODE,
  FileContent,
  HostSessionDefaults,
  PLAN_LIMIT_TOOLS_KEY,
  type StatsUsage,
} from "@polaris/protocol";
import { Effect, Match, Schema } from "effect";
import type {
  ConstellationStatsView,
  FileContentView,
  IpcError,
  Plain,
  PricedStatsUsage,
  RequestInput,
  RequestMethod,
  RequestOutput,
  Result,
} from "../../../desktop/src/shared/api.ts";
import { PREVIEW_IMAGE_MAX_BYTES } from "../../../desktop/src/shared/languages.ts";
import { imageAdmission } from "../../../desktop/src/main/imageAdmission.ts";
import {
  constellationError,
  ImageUnavailableError,
  type TaggedFailure,
  toIpcError,
} from "./errors.ts";
import type { LiveRelayHost, RelayHostConnection } from "./hostConnection.ts";

export type HostLookup = (hostKey: string) => RelayHostConnection | undefined;

export type WebRequestHandler<M extends RequestMethod> = (
  input: RequestInput<M>
) => Promise<Result<RequestOutput<M>>>;

export type PartialHandlers = { [M in RequestMethod]?: WebRequestHandler<M> };

export const ok = <A>(value: A): Result<A> => ({ ok: true, value });

export const fail = <A = never>(error: IpcError): Result<A> => ({ ok: false, error });

export const runOnHost = <A, E extends TaggedFailure>(
  lookup: HostLookup,
  hostKey: string,
  use: (live: LiveRelayHost) => Effect.Effect<A, E>,
  mapError: (error: TaggedFailure) => IpcError = toIpcError
): Promise<Result<A>> => {
  const connection = lookup(hostKey);

  if (connection === undefined)
    return Promise.resolve(fail({ code: "UnknownHost", message: `no Host "${hostKey}"` }));

  return connection
    .run((live) =>
      use(live).pipe(
        Effect.map(ok),
        Effect.catch((error) => Effect.succeed(fail<A>(mapError(error))))
      )
    )
    .catch((error) => fail(toIpcError(error instanceof Error ? error : String(error))));
};

const fileContent = (live: LiveRelayHost, content: FileContent) =>
  Match.value(content).pipe(
    Match.tagsExhaustive({
      Inline: ({ text }) => Effect.succeed<FileContentView>({ kind: "text", text }),
      Blob: ({ blobId }) =>
        Effect.map(live.blobs.take(blobId), (bytes): FileContentView => ({ kind: "bytes", bytes })),
    })
  );

const unpricedUsage = (usage: Plain<StatsUsage>): PricedStatsUsage => ({
  ...usage,
  estimates: [],
});

const unpricedStats = (stats: Plain<ConstellationStats>): ConstellationStatsView => ({
  stats,
  usage: {
    total: unpricedUsage(stats.usage.total),
    perTask: stats.usage.perTask.map((t) => ({ taskId: t.taskId, usage: unpricedUsage(t.usage) })),
    perRole: stats.usage.perRole.map((r) => ({ role: r.role, usage: unpricedUsage(r.usage) })),
    perDigest: stats.lead.digests.map((d) => unpricedUsage(d.usage)),
  },
  pricesFetchedAt: null,
});

const readImage = (live: LiveRelayHost, path: string) =>
  Effect.gen(function* () {
    const read = yield* live.client["files.read"]({
      path,
      offset: 0,
      length: PREVIEW_IMAGE_MAX_BYTES,
    });

    const content = yield* fileContent(live, read.content);

    if (read.size > PREVIEW_IMAGE_MAX_BYTES)
      return yield* Effect.fail(
        new ImageUnavailableError({ message: "Image exceeds the preview file limit" })
      );

    const bytes = content.kind === "text" ? new TextEncoder().encode(content.text) : content.bytes;

    // The Desktop App's own admission: rasters, then SVG, BMP and ICO measured before decoding.
    const measure = yield* Effect.try({
      try: () => imageAdmission(bytes, read.mimeType),
      catch: (error) =>
        new ImageUnavailableError({
          message: error instanceof Error ? error.message : "Polaris can't preview this image",
        }),
    });

    return { bytes, mimeType: measure.mimeType, width: measure.width, height: measure.height };
  });

export const coreDaemonHandlers = (
  lookup: HostLookup,
  publishSessionDefaults: (hostKey: string, defaults: typeof HostSessionDefaults.Type) => void
): PartialHandlers => {
  const on = <A, E extends TaggedFailure>(
    hostKey: string,
    use: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) => runOnHost(lookup, hostKey, use);

  const onConstellation = <A, E extends TaggedFailure>(
    hostKey: string,
    use: (live: LiveRelayHost) => Effect.Effect<A, E>
  ) => runOnHost(lookup, hostKey, use, constellationError);

  return {
    dispatch: ({ hostKey, commandId, command }) =>
      on(hostKey, (s) => s.client.dispatch({ commandId, command })),
    "files.listDir": ({ hostKey, path }) => on(hostKey, (s) => s.client["files.listDir"]({ path })),
    "files.stat": ({ hostKey, path }) => on(hostKey, (s) => s.client["files.stat"]({ path })),
    "images.read": ({ hostKey, path }) => on(hostKey, (s) => readImage(s, path)),
    "files.read": ({ hostKey, ...payload }) =>
      on(hostKey, (s) =>
        Effect.flatMap(s.client["files.read"](payload), (read) =>
          Effect.map(fileContent(s, read.content), (content) => ({
            size: read.size,
            mimeType: read.mimeType,
            content,
          }))
        )
      ),
    "files.searchPaths": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["files.searchPaths"](payload)),
    "files.grep": ({ hostKey, ...payload }) => on(hostKey, (s) => s.client["files.grep"](payload)),
    "files.create": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["files.create"](payload)),
    "files.rename": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["files.rename"](payload)),
    "files.delete": ({ hostKey, ...payload }) =>
      on(hostKey, (s) =>
        s.client["files.delete"](payload).pipe(
          Effect.catchTag("FileError", (error) =>
            Effect.fail<TaggedFailure>({
              _tag: error.code === "ENOTSUP" ? "TrashUnavailable" : "FileError",
              message: error.message,
            })
          )
        )
      ),
    "git.diff": ({ hostKey, cwd, spec }) =>
      on(hostKey, (s) =>
        Effect.flatMap(s.client["git.diff"]({ cwd, spec }), (diff) =>
          Effect.map(s.blobs.take(diff.blobId), (bytes) => ({
            bytes,
            files: diff.files,
            fileIndex: diff.fileIndex,
            otherChanges: diff.otherChanges,
            trees: diff.trees,
          }))
        )
      ),
    "git.show": ({ hostKey, ...payload }) =>
      on(hostKey, (s) =>
        Effect.flatMap(s.client["git.show"](payload), (shown) =>
          Effect.map(fileContent(s, shown.content), (content) => ({
            size: shown.size,
            mimeType: shown.mimeType,
            content,
          }))
        )
      ),
    "git.status": ({ hostKey, ...payload }) => on(hostKey, (s) => s.client["git.status"](payload)),
    "git.init": ({ hostKey, ...payload }) => on(hostKey, (s) => s.client["git.init"](payload)),
    "git.stage": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => Effect.as(s.client["git.stage"](payload), null)),
    "git.unstage": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => Effect.as(s.client["git.unstage"](payload), null)),
    "git.discard": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => Effect.as(s.client["git.discard"](payload), null)),
    "git.log": ({ hostKey, ...payload }) => on(hostKey, (s) => s.client["git.log"](payload)),
    "git.blame": ({ hostKey, ...payload }) => on(hostKey, (s) => s.client["git.blame"](payload)),
    "origins.match": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["origins.match"](payload)),
    "harness.models": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["harness.models"](payload)),
    "harness.commands": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["harness.commands"](payload)),
    "harness.spinnerVerbs": ({ hostKey, cwd }) =>
      on(hostKey, (s) => s.client["harness.spinnerVerbs"]({ cwd })),
    "harness.availability": ({ hostKey, refresh }) =>
      on(hostKey, (s) => s.client["harness.availability"]({ refresh })),
    "session.turns": ({ hostKey, sessionId, beforeIndex, limit }) =>
      on(hostKey, (s) => s.client["session.turns"]({ sessionId, beforeIndex, limit })),
    "settings.getSessionDefaults": ({ hostKey }) =>
      on(hostKey, (s) =>
        s.client["settings.get"]({ key: "sessions.defaults" }).pipe(
          Effect.map((entry) => Schema.decodeUnknownSync(HostSessionDefaults)(entry.value))
        )
      ),
    "settings.setSessionDefault": ({ hostKey, harness, value }) =>
      on(hostKey, (s) =>
        Effect.gen(function* () {
          const fields = value ?? {
            model: null,
            effort: null,
            permissionMode: DEFAULT_PERMISSION_MODE,
          };

          for (const [field, settingValue] of Object.entries(fields)) {
            yield* s.client["settings.set"]({
              key: `sessions.defaults.${harness}.${field}`,
              value: settingValue,
            });
          }

          const entry = yield* s.client["settings.get"]({ key: "sessions.defaults" });

          publishSessionDefaults(
            hostKey,
            Schema.decodeUnknownSync(HostSessionDefaults)(entry.value)
          );

          return null;
        })
      ),
    "usage.query": ({ hostKey, ...payload }) =>
      on(hostKey, (s) =>
        Effect.map(s.client["usage.query"](payload), (report) => ({
          report,
          estimates: [],
          pricesFetchedAt: null,
        }))
      ),
    "usage.codexbar": ({ hostKey }) =>
      on(hostKey, (s) =>
        s.client["settings.get"]({ key: "usage.codexbar", scope: "host" }).pipe(
          Effect.map(({ value }) => (Schema.is(Schema.Boolean)(value) ? value : null))
        )
      ),
    "usage.setCodexbar": ({ hostKey, enabled }) =>
      on(hostKey, (s) =>
        Effect.as(
          s.client["settings.set"]({ key: "usage.codexbar", scope: "host", value: enabled }),
          null
        )
      ),
    "usage.planLimitTools": ({ hostKey }) =>
      on(hostKey, (s) =>
        Effect.map(
          s.client["settings.get"]({ key: PLAN_LIMIT_TOOLS_KEY, scope: "host" }),
          ({ value }) => value !== false
        )
      ),
    "usage.setPlanLimitTools": ({ hostKey, enabled }) =>
      on(hostKey, (s) =>
        Effect.as(
          s.client["settings.set"]({ key: PLAN_LIMIT_TOOLS_KEY, scope: "host", value: enabled }),
          null
        )
      ),
    "attachments.stage": async ({ hostKey, bytes, ...payload }) => {
      const connection = lookup(hostKey);

      if (connection === undefined)
        return fail({ code: "UnknownHost", message: `no Host "${hostKey}"` });

      return connection
        .withBlob(bytes, (blobId, s) =>
          s.client["attachments.stage"]({ ...payload, blobId }).pipe(
            Effect.map(ok),
            Effect.catch((error) => Effect.succeed(fail(toIpcError(error))))
          )
        )
        .catch((error) => fail(toIpcError(error instanceof Error ? error : String(error))));
    },
    "attachments.settings": ({ hostKey }) =>
      on(hostKey, (s) => s.client["attachments.settings"]({})),
    "attachments.setSettings": ({ hostKey, settings }) =>
      on(hostKey, (s) => Effect.as(s.client["attachments.setSettings"]({ settings }), null)),
    "attachments.clear": ({ hostKey, workspaceId }) =>
      on(hostKey, (s) => s.client["attachments.clear"]({ workspaceId })),
    "extensions.list": ({ hostKey }) => on(hostKey, (s) => s.client["extensions.list"]()),
    "extensions.pair": ({ hostKey, name, grant }) =>
      on(hostKey, (s) => s.client["extensions.pair"]({ name, grant })),
    "extensions.revoke": ({ hostKey, id }) =>
      on(hostKey, (s) => s.client["extensions.revoke"]({ id })),
    "sessions.autoArchive": ({ hostKey }) =>
      on(hostKey, (s) => s.client["sessions.autoArchive"]({})),
    "sessions.setAutoArchive": ({ hostKey, settings }) =>
      on(hostKey, (s) => Effect.as(s.client["sessions.setAutoArchive"]({ settings }), null)),
    "sessions.idleCompaction": ({ hostKey }) =>
      on(hostKey, (s) => s.client["sessions.idleCompaction"]({})),
    "sessions.setIdleCompaction": ({ hostKey, settings }) =>
      on(hostKey, (s) => Effect.as(s.client["sessions.setIdleCompaction"]({ settings }), null)),
    "sessions.suggestedReplies": ({ hostKey }) =>
      on(hostKey, (s) => s.client["sessions.suggestedReplies"]({})),
    "sessions.setSuggestedReplies": ({ hostKey, settings }) =>
      on(hostKey, (s) => Effect.as(s.client["sessions.setSuggestedReplies"]({ settings }), null)),
    "sessions.visuals": ({ hostKey }) => on(hostKey, (s) => s.client["sessions.visuals"]({})),
    "sessions.setVisuals": ({ hostKey, settings }) =>
      on(hostKey, (s) => Effect.as(s.client["sessions.setVisuals"]({ settings }), null)),
    "developerMode.get": ({ hostKey }) => on(hostKey, (s) => s.client["developerMode.get"]({})),
    "developerMode.set": ({ hostKey, enabled }) =>
      on(hostKey, (s) => s.client["developerMode.set"]({ enabled })),
    "developerMode.setWorkspace": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["developerMode.setWorkspace"](payload)),
    "continuity.markRead": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["continuity.markRead"](payload)),
    "continuity.saveDraft": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["continuity.saveDraft"](payload)),
    "review.runRiskSummary": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["review.runRiskSummary"](payload)),
    "review.runWalkthrough": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["review.runWalkthrough"](payload)),
    "review.stopWalkthrough": ({ hostKey, summaryId }) =>
      on(hostKey, (s) => Effect.as(s.client["review.stopWalkthrough"]({ summaryId }), null)),
    "review.riskSummary": ({ hostKey, ref }) =>
      on(hostKey, (s) => s.client["review.riskSummary"]({ ref })),
    "review.verdicts": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["review.verdicts"](payload)),
    "review.askFinding": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["review.askFinding"](payload)),
    "review.reviewerSettings": ({ hostKey, workspaceId }) =>
      on(hostKey, (s) => s.client["review.reviewerSettings"]({ workspaceId })),
    "review.setReviewerSettings": ({ hostKey, settings }) =>
      on(hostKey, (s) => Effect.as(s.client["review.setReviewerSettings"]({ settings }), null)),
    "session.acceptPlan": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["session.acceptPlan"](payload)),
    "session.draftAccept": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["session.draftAccept"](payload)),
    "session.commitAccepted": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["session.commitAccepted"](payload)),
    "session.pushAccepted": ({ hostKey, ...payload }) =>
      on(hostKey, (s) => s.client["session.pushAccepted"](payload)),
    "constellation.plan": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.plan"](payload)),
    "constellation.dispatch": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.dispatch"](payload)),
    "constellation.review": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.review"](payload)),
    "constellation.answer": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.answer"](payload)),
    "constellation.message": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.message"](payload)),
    "constellation.set_state": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.set_state"](payload)),
    "constellation.status": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.status"](payload)),
    "constellation.worker.start": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.worker.start"](payload)),
    "constellation.logbook.note": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.logbook.note"](payload)),
    "constellation.loop": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["constellation.loop"](payload)),
    "constellation.defaults.get": ({ hostKey }) =>
      onConstellation(hostKey, (s) => s.client["constellation.defaults.get"]({})),
    "constellation.stats": ({ hostKey, constellationId }) =>
      on(hostKey, (s) =>
        Effect.map(s.client["constellation.stats"]({ constellationId }), unpricedStats)
      ),
    "host.resources.get": ({ hostKey }) =>
      onConstellation(hostKey, (s) => s.client["host.resources.get"]({})),
    "host.resources.declare": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["host.resources.declare"](payload)),
    "host.resources.remove": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["host.resources.remove"](payload)),
    "host.resources.release": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["host.resources.release"](payload)),
    "host.workers.setCap": ({ hostKey, ...payload }) =>
      onConstellation(hostKey, (s) => s.client["host.workers.setCap"](payload)),
  };
};
