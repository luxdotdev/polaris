import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type AttachmentId, SessionId, WorkspaceId } from "@polaris/protocol";
import { assert, choice, host, knownBug, test, type Choice } from "@anomaly/tear/mbt";
import { Context, Effect, Exit, Layer, Result, Scope, Stream } from "effect";
import { AttachmentStore, ServiceError } from "../services.ts";
import { AttachmentMaintenance, AttachmentStoreLive } from "./AttachmentStore.ts";

type SessionKey = "s1" | "s2" | null;

type WorkspaceKey = "ws-arch" | "ws-keep";

type Act =
  | { op: "stage"; session: SessionKey; workspace: WorkspaceKey; streamed: boolean }
  | { op: "stageFail"; session: SessionKey; workspace: WorkspaceKey }
  | { op: "archive"; session: "s1" | "s2" }
  | { op: "clearWorkspace"; workspace: WorkspaceKey }
  | { op: "clearAll" };

type Reply =
  | { op: "stage"; ok: boolean; key?: string; error?: string }
  | { op: "stageFail"; ok: false }
  | { op: "archive"; session: "s1" | "s2"; ok: boolean; error?: string }
  | { op: "clearWorkspace"; workspace: WorkspaceKey; ok: boolean; error?: string }
  | { op: "clearAll"; files: number; ok: boolean; error?: string };

interface StagedRecord {
  readonly key: string;
  readonly id: AttachmentId;
  readonly hostPath: string;
  readonly session: SessionKey;
  readonly workspace: WorkspaceKey;
}

interface Snap {
  readonly readable: ReadonlyArray<string>;
}

interface App {
  readonly dir: string;
  readonly scope: Scope.Closeable;
  readonly store: AttachmentStore["Service"];
  readonly maintenance: AttachmentMaintenance["Service"];
  readonly staged: Map<string, StagedRecord>;
  nextKey: number;
}

const tempDirs = new Set<string>();

process.on("exit", () => {
  for (const dir of tempDirs) rmSync(dir, { recursive: true, force: true });
});

const toSessionId = (s: SessionKey): SessionId | null => (s === null ? null : SessionId.make(s));

const toWorkspaceId = (w: WorkspaceKey): WorkspaceId => WorkspaceId.make(w);

const classifyError = (message: string): string => {
  const code = message.match(/\bE[A-Z]+\b/)?.[0];

  return code ?? "error";
};

const PAYLOAD = new TextEncoder().encode("payload-bytes");

const slowChunks = (): Stream.Stream<Uint8Array, ServiceError> =>
  Stream.fromIterable([PAYLOAD.subarray(0, 4), PAYLOAD.subarray(4)]).pipe(
    Stream.mapEffect((chunk) => Effect.sleep("2 millis").pipe(Effect.as(chunk)))
  );

const failingChunks = (): Stream.Stream<Uint8Array, ServiceError> =>
  Stream.concat(
    Stream.make(PAYLOAD.subarray(0, 4)),
    Stream.fail(new ServiceError({ service: "tear", message: "upload aborted" }))
  );

const perform = async (app: App, action: Act): Promise<Reply> => {
  switch (action.op) {
    case "stage": {
      const result = await Effect.runPromise(
        Effect.result(
          app.store.stage({
            sessionId: toSessionId(action.session),
            workspaceId: toWorkspaceId(action.workspace),
            name: "doc.txt",
            mimeType: "text/plain",
            bytes: action.streamed ? slowChunks() : PAYLOAD,
          })
        )
      );

      if (Result.isFailure(result)) {
        return { op: "stage", ok: false, error: classifyError(result.failure.message) };
      }

      const key = `a${++app.nextKey}`;
      app.staged.set(key, {
        key,
        id: result.success.id,
        hostPath: result.success.hostPath,
        session: action.session,
        workspace: action.workspace,
      });

      return { op: "stage", ok: true, key };
    }

    case "stageFail": {
      await Effect.runPromise(
        Effect.result(
          app.store.stage({
            sessionId: toSessionId(action.session),
            workspaceId: toWorkspaceId(action.workspace),
            name: "bad.txt",
            mimeType: "text/plain",
            bytes: failingChunks(),
          })
        )
      );

      return { op: "stageFail", ok: false };
    }

    case "archive": {
      const res = await Effect.runPromise(
        Effect.result(app.store.onSessionArchived(SessionId.make(action.session)))
      );

      return Result.isFailure(res)
        ? {
            op: "archive",
            session: action.session,
            ok: false,
            error: classifyError(res.failure.message),
          }
        : { op: "archive", session: action.session, ok: true };
    }

    case "clearWorkspace": {
      const res = await Effect.runPromise(
        Effect.result(app.maintenance.clearNow({ workspaceId: toWorkspaceId(action.workspace) }))
      );

      return Result.isFailure(res)
        ? {
            op: "clearWorkspace",
            workspace: action.workspace,
            ok: false,
            error: classifyError(res.failure.message),
          }
        : { op: "clearWorkspace", workspace: action.workspace, ok: true };
    }

    case "clearAll": {
      const res = await Effect.runPromise(Effect.result(app.maintenance.clearNow()));

      return Result.isFailure(res)
        ? { op: "clearAll", files: 0, ok: false, error: classifyError(res.failure.message) }
        : { op: "clearAll", files: res.success.files, ok: true };
    }
  }
};

const attachmentsHost = host<App, Act, Reply, Snap>({
  async open() {
    const dir = mkdtempSync(join(tmpdir(), "polaris-attach-tear-"));
    tempDirs.add(dir);

    const scope = Effect.runSync(Scope.make());

    const context = await Effect.runPromise(
      Layer.buildWithScope(
        AttachmentStoreLive({
          root: join(dir, "staging"),
          settingsPath: join(dir, "attachment-settings.json"),
        }),
        scope
      )
    );

    const store = Context.get(context, AttachmentStore);
    const maintenance = Context.get(context, AttachmentMaintenance);

    await Effect.runPromise(
      maintenance.setSettings({
        default: { kind: "on-archive" },
        workspaces: { "ws-keep": { kind: "never" } },
      })
    );

    return {
      dir,
      scope,
      store,
      maintenance,
      staged: new Map(),
      nextKey: 0,
    };
  },
  act: (app, action) => perform(app, action),
  round: (app, actions) => Promise.all(actions.map((a) => perform(app, a))),
  async observe(app) {
    const all = [...app.staged.values()];

    if (all.length === 0) return { readable: [] };

    const got = await Effect.runPromise(app.store.get(all.map((r) => r.id)));
    const found = new Set<string>(got.map((a) => a.id));

    const readable = all
      .flatMap((r) => (found.has(r.id) && existsSync(r.hostPath) ? [r.key] : []))
      .toSorted();

    return { readable };
  },
  async close(app) {
    await Effect.runPromise(Scope.close(app.scope, Exit.void));
    rmSync(app.dir, { recursive: true, force: true });
    tempDirs.delete(app.dir);
  },
});

interface Tracked {
  readonly key: string;
  readonly session: SessionKey;
  readonly workspace: WorkspaceKey;
  readonly racedArchive: boolean;
}

interface State {
  live: Array<Tracked>;
  archivedInStep: Array<"s1" | "s2">;
  clearedInStep: Array<WorkspaceKey>;
  clearedAllInStep: boolean;
  lastStep: number;
}

const handleStageReply = (
  state: State,
  action: Extract<Act, { op: "stage" }>,
  reply: Extract<Reply, { op: "stage" }>
) => {
  if (!reply.ok) {
    if (action.session !== null && state.archivedInStep.includes(action.session)) {
      knownBug("archive-deletes-in-flight-stage", { issue: "ENG-1441" });
    }

    if (state.clearedAllInStep) {
      knownBug("clear-all-deletes-in-flight-stage", { issue: "ENG-1441" });
    }

    assert(
      false,
      "stage-succeeds",
      `stage(${action.session ?? "pending"}/${action.workspace}) failed: ${reply.error}`
    );
  }

  if (reply.key === undefined) return;

  const archived =
    action.session !== null &&
    action.workspace === "ws-arch" &&
    state.archivedInStep.includes(action.session);

  if (state.clearedAllInStep || archived || state.clearedInStep.includes(action.workspace)) return;

  state.live.push({
    key: reply.key,
    session: action.session,
    workspace: action.workspace,
    racedArchive: action.session !== null && state.archivedInStep.includes(action.session),
  });
};

export default test<Act, State, { store: typeof attachmentsHost }>({
  id: "attachment-store",
  maxSteps: 10,
  concurrency: 3,
  hosts: { store: attachmentsHost },
  state: () => ({
    live: [],
    archivedInStep: [],
    clearedInStep: [],
    clearedAllInStep: false,
    lastStep: 0,
  }),
  choices(): Choice<Act>[] {
    return [
      choice<Act>({ op: "stage", session: "s1", workspace: "ws-arch", streamed: false }, 2),
      choice<Act>({ op: "stage", session: "s1", workspace: "ws-keep", streamed: false }, 2),
      choice<Act>({ op: "stage", session: "s1", workspace: "ws-keep", streamed: true }, 2),
      choice<Act>({ op: "stage", session: null, workspace: "ws-keep", streamed: false }, 2),
      choice<Act>({ op: "stage", session: null, workspace: "ws-arch", streamed: false }, 2),
      choice<Act>({ op: "stageFail", session: "s1", workspace: "ws-arch" }, 2),
      choice<Act>({ op: "archive", session: "s1" }, 2),
      choice<Act>({ op: "clearWorkspace", workspace: "ws-arch" }, 2),
      choice<Act>({ op: "clearAll" }, 1),
    ];
  },
  act(w, a) {
    if (w.step !== w.state.lastStep) {
      w.state.lastStep = w.step;
      w.state.archivedInStep = [];
      w.state.clearedInStep = [];
      w.state.clearedAllInStep = false;
    }

    if (a.op === "archive") w.state.archivedInStep.push(a.session);

    if (a.op === "clearWorkspace") w.state.clearedInStep.push(a.workspace);

    if (a.op === "clearAll") w.state.clearedAllInStep = true;

    w.hosts.store.send(a);
  },
  reply(w, sent, raw) {
    // SAFETY: local host returns Reply for every Act.
    const r = raw as Reply;

    if (r.op === "stage" && sent.action.op === "stage") {
      handleStageReply(w.state, sent.action, r);

      return;
    }

    if (r.op === "archive") {
      w.state.live = w.state.live.filter(
        (item) => !(item.session === r.session && item.workspace === "ws-arch")
      );
    } else if (r.op === "clearWorkspace") {
      w.state.live = w.state.live.filter((item) => item.workspace !== r.workspace);
    } else if (r.op === "clearAll") {
      w.state.live = [];
    }
  },
  check(w) {
    const readable = new Set(w.snapshots.store.readable);
    const missing = w.state.live.filter((item) => !readable.has(item.key));

    if (missing.length > 0 && missing.every((m) => m.racedArchive)) {
      knownBug("archive-deletes-in-flight-stage", { issue: "ENG-1441" });
    }

    assert(
      missing.length === 0,
      "staged-stays-readable",
      `missing staged attachments: ${missing.map((m) => `${m.key}(${m.session ?? "pending"}/${m.workspace})`).join(", ")}`
    );
  },
});
