/**
 * `delegate` (apps/gateway/README.md): starts an Agent Session as the Remote Agent, with its
 * Starter, in the route's Permission Mode. A retry with the same `requestId` starts nothing more.
 * With `session`, sends more work to one it started instead (`moreWork.ts`).
 */
import {
  Actor,
  Command,
  CommandId,
  type DelegateInput,
  type RemoteToolResult,
  ModelId,
  SessionId,
  SessionPlacement,
  Starter,
  type Workspace,
} from "@polaris/protocol";
import { Effect, Result, type Schema } from "effect";
import type { ReadModel } from "../../store/model.ts";
import {
  callerKey,
  type RemoteCaller,
  type RemoteHarness,
  type RemotePorts,
  sessionName,
  sessionRef,
} from "./ports.ts";
import { moreWork } from "./moreWork.ts";
import { fail, ok } from "./results.ts";

const close = (wanted: string, names: ReadonlyArray<string>) =>
  names.filter((name) => {
    const a = name.toLowerCase();
    const b = wanted.toLowerCase();

    return a.includes(b) || b.includes(a) || a.slice(0, 3) === b.slice(0, 3);
  });

/** The visible Workspace called `name`, case ignored. */
export const workspaceNamed = (workspaces: Iterable<Workspace>, name: string) =>
  [...workspaces].find(
    (workspace) => !workspace.hidden && workspace.name.toLowerCase() === name.toLowerCase()
  );

const branchFor = (sessionId: string, prompt: string) => {
  const slug = prompt
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 24)
    .replace(/-+$/, "");

  return `polaris/${slug.length > 0 ? `${slug}-` : ""}${sessionId.replace(/^session_/, "").slice(0, 4)}`;
};

/** The session id a request id always maps to, so a retry names the same session. */
const sessionIdFor = (commandId: CommandId) =>
  SessionId.make(`session_${commandId.replace(/^mcp:/, "").slice(0, 32)}`);

type Picked<T> = { readonly value: T } | { readonly error: RemoteToolResult };

const pickWorkspace = (model: ReadModel, wanted: string, host: string): Picked<Workspace> => {
  const workspace = workspaceNamed(model.workspaces.values(), wanted);

  if (workspace !== undefined) return { value: workspace };
  const names: Array<string> = [];

  for (const w of model.workspaces.values()) if (!w.hidden) names.push(w.name);
  const near = close(wanted, names);

  return {
    error: fail(
      "E-WORKSPACE-UNKNOWN",
      `${host} has no workspace "${wanted}".${near.length > 0 ? ` Close: ${near.join(", ")}` : ""}`,
      `Pass one of ${host}'s workspaces; hosts lists them.`
    ),
  };
};

/** The named harness, else the first ready one: the Host's default for remote agents. */
const pickHarness = (
  harnesses: ReadonlyArray<RemoteHarness>,
  wanted: string | undefined,
  host: string
): Picked<RemoteHarness> => {
  const harness =
    wanted === undefined
      ? harnesses.find((h) => h.ready)
      : harnesses.find((h) => h.kind === wanted);

  if (harness === undefined && wanted !== undefined)
    return {
      error: fail(
        "E-HARNESS-UNKNOWN",
        `${host} has no harness "${wanted}". It has: ${harnesses.map((h) => h.kind).join(", ")}`,
        "Pass one of those, or leave harness out."
      ),
    };

  if (harness?.ready === true) return { value: harness };

  return {
    error: fail(
      "E-HARNESS-UNAVAILABLE",
      harness === undefined
        ? `No harness is ready on ${host}`
        : `${harness.kind} is ${harness.status} on ${host}`,
      "Use another harness, or ask the user to sign in on that host."
    ),
  };
};

const modelFor = (wanted: string | undefined, selected: string | null) => {
  const id = wanted ?? selected;

  return id === null ? null : ModelId.make(id);
};

const whereText = (inWorktree: boolean, isGitRepo: boolean, branch: string) => {
  if (inWorktree) return `on a new worktree (branch ${branch})`;

  return isGitRepo
    ? "in the workspace's own checkout"
    : "in place (the workspace is not a git repository)";
};

export const delegate = Effect.fn("remote.delegate")(function* (
  ports: RemotePorts,
  caller: RemoteCaller,
  input: DelegateInput,
  raw: typeof Schema.Json.Type
) {
  const host = caller.config.hostName;

  if (input.session !== undefined)
    return yield* moreWork(ports, caller, { ...input, session: input.session }, raw);

  if (!caller.config.grant.includes("start"))
    return fail(
      "E-NOT-GRANTED",
      `Remote agents may not start sessions on ${host}`,
      "The user changes what remote agents may do in Settings › Remote Access.",
      null,
      "user"
    );
  // DelegateInput's check: without `session`, `workspace` is present.
  const pickedWorkspace = pickWorkspace(yield* ports.store.model, input.workspace ?? "", host);

  if ("error" in pickedWorkspace) return pickedWorkspace.error;
  const workspace = pickedWorkspace.value;
  const pickedHarness = pickHarness(yield* ports.harnesses(), input.harness, host);

  if ("error" in pickedHarness) return pickedHarness.error;
  const harness = pickedHarness.value;
  const models = input.model === undefined ? [] : yield* ports.models(harness.kind, true);

  if (input.model !== undefined && models.length > 0 && !models.includes(input.model))
    return fail(
      "E-MODEL-UNKNOWN",
      `${harness.kind} on ${host} has no model "${input.model}". It has: ${models.join(", ")}`,
      "Pass one of those, or leave model out."
    );

  const call = ports.idempotency.begin(callerKey(caller), "delegate", input.requestId, raw);
  const sessionId = sessionIdFor(call.id);
  const selected = ports.defaults(harness.kind);
  const inWorktree = input.worktree !== false && workspace.isGitRepo;
  const branch = branchFor(sessionId, input.prompt);
  const agent = { clientId: caller.agent.clientId, name: caller.agent.name };

  const command = Command.cases.StartSession.make({
    sessionId,
    workspaceId: workspace.id,
    harness: harness.kind,
    placement: inWorktree
      ? SessionPlacement.cases.NewWorktree.make({ branch, baseRef: null })
      : SessionPlacement.cases.InPlace.make({}),
    permissionMode: caller.config.permissionMode ?? selected.permissionMode,
    model: modelFor(input.model, selected.model),
    effort: selected.effort,
    serviceTier: null,
    prompt: input.prompt,
    attachments: [],
  });

  const dispatched = yield* ports
    .dispatch({
      commandId: CommandId.make(call.id),
      command,
      deviceLabel: caller.agent.name,
      actor: Actor.cases.RemoteAgent.make(agent),
      starter: Starter.cases.RemoteAgent.make(agent),
    })
    .pipe(Effect.result);

  if (Result.isFailure(dispatched)) {
    call.rejected();

    return fail(
      "E-START",
      `${host} could not start the session: ${dispatched.failure.message}`,
      "Correct what the message names and call again."
    );
  }

  const started = (yield* ports.store.model).sessions.get(sessionId)?.session;
  const ref = started === undefined ? null : sessionRef(started, workspace.name, caller.agent);
  const name = sessionName({ id: sessionId });
  const where = whereText(inWorktree, workspace.isGitRepo, branch);

  return ok(
    `Started ${name} on ${host}: ${harness.kind} in ${workspace.name}, ${where}. It is ${started?.state ?? "starting"}.`,
    `session {host: "${host}", session: "${name}", wait: 45} holds until it finishes or needs the user.`,
    ref
  );
});
