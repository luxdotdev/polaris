/**
 * Fetches an Agent Session's Schema Diff (`data.schemaDiff`) when its Review opens, when the
 * Turn picked changes and when a Turn ends; never on a timer. Null while there is nothing to
 * show: before the first answer, on a Daemon without the capability, or when it failed.
 */
import { type DataSchemaDiff, type SessionId, TurnId } from "@polaris/protocol";
import { useEffect, useState } from "react";
import { useDataApi } from "../../data/index.ts";

export interface SchemaDiffQuery {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  /** One Turn's diff; the whole session's when undefined. */
  readonly turn: TurnId | undefined;
  /** `turn`'s group, `turn` first: the diff spans them all (ENG-672). */
  readonly turns?: ReadonlyArray<TurnId> | undefined;
  /** The Host has `data.schemaDiff`; nothing is fetched without it. */
  readonly supported: boolean;
  /** Turns that have ended: a new one fetches again. */
  readonly ended: number;
}

/** The Schema Diff for the query on screen; `last` is the session's previous answer, kept to show beside it. */
export type SchemaDiffState =
  | { readonly kind: "reading"; readonly last: DataSchemaDiff | null }
  | { readonly kind: "ready"; readonly value: DataSchemaDiff }
  | { readonly kind: "failed"; readonly message: string; readonly last: DataSchemaDiff | null };

type Answer =
  | { readonly ok: true; readonly value: DataSchemaDiff }
  | { readonly ok: false; readonly message: string };

interface Answered {
  readonly scope: string;
  readonly key: string;
  readonly answer: Answer;
  readonly last: DataSchemaDiff | null;
}

/** A failure keeps what was shown for this key; Unsupported never had anything. */
const settle = (before: Answered | null, scope: string, key: string, answer: Answer): Answered => {
  const kept = before?.scope === scope ? before : null;
  const last = kept === null ? null : kept.answer.ok ? kept.answer.value : kept.last;

  if (!answer.ok && kept?.key === key && kept.answer.ok) return kept;

  return { scope, key, answer, last };
};

/** Null on a Daemon without the capability, or once it answered Unsupported. */
export const useSchemaDiffState = ({
  hostKey,
  sessionId,
  turn,
  turns,
  supported,
  ended,
}: SchemaDiffQuery): SchemaDiffState | null => {
  const api = useDataApi();
  const [answered, setAnswered] = useState<Answered | null>(null);
  const [unsupported, setUnsupported] = useState<string | null>(null);

  const group = turns?.join("\u0000") ?? "";
  const scope = `${hostKey}\u0000${sessionId}`;
  const key = `${scope}\u0000${turn ?? ""}\u0000${group}`;

  useEffect(() => {
    if (!supported) return undefined;
    let live = true;

    const span = group === "" ? undefined : group.split("\u0000").map((id) => TurnId.make(id));

    void api.schemaDiff({ hostKey, sessionId }, turn, span).then((result) => {
      if (!live) return;

      if (!result.ok && result.error.code === "Unsupported") return setUnsupported(scope);

      const answer: Answer = result.ok
        ? { ok: true, value: result.value }
        : { ok: false, message: result.error.message };

      setAnswered((before) => settle(before, scope, key, answer));
    });

    return () => {
      live = false;
    };
  }, [api, hostKey, sessionId, turn, group, supported, ended, scope, key]);

  if (!supported || unsupported === scope) return null;
  const mine = answered?.scope === scope ? answered : null;

  if (mine?.key !== key) {
    const last = mine === null ? null : mine.answer.ok ? mine.answer.value : mine.last;

    return { kind: "reading", last };
  }

  return mine.answer.ok
    ? { kind: "ready", value: mine.answer.value }
    : { kind: "failed", message: mine.answer.message, last: mine.last };
};

/** The answer for this query, or null: before it, on a Daemon without it, or failed. */
export const useSchemaDiff = (query: SchemaDiffQuery): DataSchemaDiff | null => {
  const state = useSchemaDiffState(query);

  return state?.kind === "ready" ? state.value : null;
};
