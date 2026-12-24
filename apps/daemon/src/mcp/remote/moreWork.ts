/**
 * `delegate {session, prompt}` (apps/gateway/README.md): a new Turn for a session this Remote
 * Agent started, refused for any other. A retry with the same `requestId` sends nothing more.
 */
import {
  Actor,
  type AgentSession,
  Command,
  CommandId,
  type DelegateInput,
} from "@polaris/protocol";
import { Effect, Match, Result, type Schema } from "effect";
import {
  callerKey,
  type RemoteCaller,
  type RemotePorts,
  remoteHold,
  sessionName,
  sessionRef,
  startedBy,
} from "./ports.ts";
import { fail, ok } from "./results.ts";
import { sessionsNamed } from "./session.ts";

const refusal = (caller: RemoteCaller, session: AgentSession, label: string, host: string) => {
  if (!caller.config.grant.includes("turn"))
    return fail(
      "E-NOT-GRANTED",
      `Remote agents may not send turns on ${host}`,
      "The user changes what remote agents may do in Settings › Remote Access.",
      null,
      "user"
    );

  // More work for another's session would raise an Approval (ENG-1192); until then it is refused.
  if (!startedBy(session.starter, caller.agent))
    return fail(
      "E-NOT-GRANTED",
      `${sessionName(session)} was not started by you; only the user can send it a turn`,
      "Delegate a new session with workspace, or ask the user to send it."
    );

  return Match.value(session.state).pipe(
    Match.whenOr("archived", "in-terminal", (state) =>
      fail(
        "E-SESSION-CLOSED",
        `${label} is ${state === "archived" ? "archived" : "open in the user's terminal"}`,
        "Delegate new work with workspace instead."
      )
    ),
    Match.when("needs-you", () =>
      fail(
        "E-NEEDS-USER",
        `${sessionName(session)} is waiting for the user's approval; more work cannot answer it`,
        "Tell the user to answer in Polaris, then call again.",
        null,
        "user"
      )
    ),
    Match.whenOr("starting", "working", () =>
      fail(
        "E-SESSION-BUSY",
        `${sessionName(session)} is Working; the turn was not sent`,
        "Call session with wait: 45, then send it once it is Idle."
      )
    ),
    Match.orElse(() => null)
  );
};

/** `delegate` with `session`: sends `prompt` as its next Turn, then answers at once. */
export const moreWork = Effect.fn("remote.moreWork")(function* (
  ports: RemotePorts,
  caller: RemoteCaller,
  input: DelegateInput & { readonly session: string },
  raw: typeof Schema.Json.Type
) {
  const host = caller.config.hostName;
  const model = yield* ports.store.model;
  const named = yield* sessionsNamed(model, input.session, ports.store.memoryPrivacy.exposed);

  if (named.length !== 1)
    return named.length === 0
      ? fail(
          "E-SESSION-UNKNOWN",
          `No session matches "${input.session}" on ${host}`,
          "Pass a name hosts lists under Your sessions; a prefix needs 6 or more characters."
        )
      : fail(
          "E-AMBIGUOUS",
          `"${input.session}" matches ${named.length} sessions: ${named.map((s) => `${sessionName(s)} on ${host}`).join(", ")}`,
          "Pass the full name, and host."
        );
  const found = named[0]!;
  const label = `${sessionName(found)} on ${host}`;
  const held = yield* remoteHold(model);
  const workspace = model.workspaces.get(found.workspaceId)?.name ?? "";
  const refused = refusal(caller, found, label, host);

  if (refused !== null) return refused;
  const call = ports.idempotency.begin(callerKey(caller), "delegate", input.requestId, raw);

  const sent = yield* ports
    .dispatch({
      commandId: CommandId.make(call.id),
      command: Command.cases.SendTurn.make({
        sessionId: found.id,
        prompt: input.prompt,
        attachments: [],
      }),
      deviceLabel: caller.agent.name,
      actor: Actor.cases.RemoteAgent.make({
        clientId: caller.agent.clientId,
        name: caller.agent.name,
      }),
    })
    .pipe(Effect.result);

  if (Result.isFailure(sent)) {
    call.rejected();

    return fail(
      "E-SEND",
      `${label} did not take the turn: ${sent.failure.message}`,
      "Call session to see its state, then try again.",
      sessionRef(held(found).shown, workspace, caller.agent)
    );
  }

  const now = (yield* ports.store.model).sessions.get(found.id)?.session ?? found;

  return ok(
    `Sent ${label} a new turn. It is ${now.state}.`,
    `session {host: "${host}", session: "${sessionName(now)}", wait: 45} holds until it finishes or needs the user.`,
    sessionRef(held(now).shown, workspace, caller.agent)
  );
});
