/**
 * The eval tool's `Runtime.evaluate` in REPL mode, as the DevTools console runs it (ENG-1158): a
 * script may redeclare an earlier `const` and use top-level `await`. REPL mode doesn't await a
 * promise the script ends with, so the relay asks for a handle and finishes the command with
 * `Runtime.callFunctionOn`, applying the agent's own `awaitPromise` and `returnByValue`.
 */
import type { CdpMessage } from "@polaris/protocol";
import { Option, Predicate, Schema } from "effect";
import { EVAL_MARKER } from "../harness/browser/allowlist.ts";

/** Each command's handles get their own group, released once the agent has its answer. */
const groupOf = (agentId: number) => `polaris-repl-${agentId}`;

/** Returns its receiver: a promise is awaited when asked, and a value comes back as asked. */
const RETURN_THIS = "function () { return this; }";

const decodeParams = Schema.decodeUnknownOption(Schema.Record(Schema.String, Schema.Json));

const Handle = Schema.Struct({ objectId: Schema.optionalKey(Schema.String) });

const Evaluated = Schema.Struct({
  result: Schema.optionalKey(Handle),
  exceptionDetails: Schema.optionalKey(Schema.Struct({ exception: Schema.optionalKey(Handle) })),
});

const decodeEvaluated = Schema.decodeUnknownOption(Evaluated);

/** What the agent asked for, which the follow-up applies. */
const FOLLOW_UP_KEYS = [
  "awaitPromise",
  "returnByValue",
  "generatePreview",
  "objectGroup",
  "silent",
];

interface Asked {
  readonly params: Readonly<Record<string, Schema.Json>>;
  readonly sessionId: string | undefined;
}

interface FollowUp {
  readonly agentId: number;
  readonly sessionId: string | undefined;
}

type Released = (agentId: number, sessionId: string | undefined) => CdpMessage;

export interface Routed {
  /** For the agent, or null when the message was the relay's own. */
  readonly toAgent: CdpMessage | null;
  readonly toDesktop: ReadonlyArray<CdpMessage>;
}

const withSession = (message: CdpMessage, sessionId: string | undefined): CdpMessage =>
  sessionId === undefined ? message : { ...message, sessionId };

/** One agent socket's evaluates in flight. The relay's own ids are negative; agents count up. */
export class ReplEvaluate {
  private readonly evaluating = new Map<number, Asked>();
  private readonly following = new Map<number, FollowUp>();
  private readonly releasing = new Set<number>();
  private nextId = -1;

  /** The agent's command as it goes to the Desktop App; agent-browser's own pass unchanged. */
  outgoing(message: CdpMessage): CdpMessage {
    if (message.method !== "Runtime.evaluate" || !Predicate.isNumber(message.id)) return message;
    const params = decodeParams(message.params);

    if (Option.isNone(params) || "replMode" in params.value) return message;
    const { expression } = params.value;

    if (!Predicate.isString(expression) || !expression.startsWith(EVAL_MARKER)) return message;
    this.evaluating.set(message.id, { params: params.value, sessionId: message.sessionId });

    return {
      ...message,
      params: {
        ...params.value,
        expression: expression.slice(EVAL_MARKER.length),
        replMode: true,
        awaitPromise: true,
        returnByValue: false,
        objectGroup: groupOf(message.id),
      },
    };
  }

  /** A message from the Desktop App: passed on, finished with a follow-up, or the relay's own. */
  incoming(message: CdpMessage): Routed {
    const id = message.id;

    if (!Predicate.isNumber(id)) return { toAgent: message, toDesktop: [] };

    if (this.releasing.delete(id)) return { toAgent: null, toDesktop: [] };
    const followed = this.following.get(id);

    if (followed !== undefined) {
      this.following.delete(id);

      return {
        toAgent: { ...message, id: followed.agentId },
        toDesktop: [this.release(followed.agentId, followed.sessionId)],
      };
    }

    const asked = this.evaluating.get(id);

    if (asked === undefined) return { toAgent: message, toDesktop: [] };
    this.evaluating.delete(id);

    return this.evaluated(id, asked, message);
  }

  private evaluated(agentId: number, asked: Asked, message: CdpMessage): Routed {
    const evaluated = Option.getOrNull(decodeEvaluated(message.result));
    const objectId = evaluated?.result?.objectId;
    const exceptionHandle = evaluated?.exceptionDetails?.exception?.objectId;

    if (objectId === undefined || evaluated?.exceptionDetails !== undefined) {
      const held = objectId !== undefined || exceptionHandle !== undefined;

      return {
        toAgent: message,
        toDesktop: held ? [this.release(agentId, asked.sessionId)] : [],
      };
    }

    const followId = this.nextId--;
    this.following.set(followId, { agentId, sessionId: asked.sessionId });

    const wanted = FOLLOW_UP_KEYS.flatMap((key) => {
      const value = asked.params[key];

      return value === undefined ? [] : [[key, value] as const];
    });

    // Unnamed, its handle would join the relay's group and die with it: "" keeps it ungrouped.
    const params = {
      objectId,
      functionDeclaration: RETURN_THIS,
      objectGroup: "",
      ...Object.fromEntries(wanted),
    };

    return {
      toAgent: null,
      toDesktop: [
        withSession({ id: followId, method: "Runtime.callFunctionOn", params }, asked.sessionId),
      ],
    };
  }

  private readonly release: Released = (agentId, sessionId) => {
    const id = this.nextId--;
    this.releasing.add(id);

    return withSession(
      { id, method: "Runtime.releaseObjectGroup", params: { objectGroup: groupOf(agentId) } },
      sessionId
    );
  };
}
