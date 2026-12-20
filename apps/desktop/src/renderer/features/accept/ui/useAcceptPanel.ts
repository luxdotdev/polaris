/**
 * The accept popover's state: the Daemon's plan and drafted message for the Turns chosen,
 * the user's edits, the branch (Settings → Sessions, per Workspace), and the run.
 */
import {
  AcceptBranch,
  type AcceptDraft,
  type AcceptPlan,
  type SessionId,
  type TurnId,
} from "@polaris/protocol";
import { useEffect, useMemo, useState } from "react";
import {
  type AcceptBranchChoice,
  acceptBranchFor,
  acceptBranchMode,
  workspaceKeyOf,
} from "../../../../shared/acceptBranch.ts";
import { parseGitHubRemote, repoKey } from "../../../../shared/github.ts";
import type { Plain } from "../../../store/plain.ts";
import { usePulls } from "../../pulls/store.ts";
import { branchFromPrompt } from "../../session/model/newSession.ts";
import { useSettings } from "../../settings/store.ts";
import { acceptPorts, fetchDraft, fetchPlan } from "../data/ports.ts";
import { acceptKey, submitAccept, useAcceptRun } from "../data/runs.ts";
import { acceptEnd, accountLine, type AcceptEnd } from "../model/action.ts";
import type { AcceptRequest } from "../model/flow.ts";
import { type Loaded, panelViewOf } from "../model/panel.ts";
import type { Sent } from "../model/run.ts";
import { hasClientCapability } from "../../bridge.ts";

export interface PanelSession {
  readonly hostKey: string;
  readonly sessionId: SessionId;
  readonly workspaceId: string;
  readonly title: string;
  readonly linked: boolean;
}

export interface Fields {
  readonly title: string;
  readonly body: string;
  readonly prTitle: string;
  readonly prBody: string;
  readonly turnTitles: ReadonlyArray<string>;
}

const LOADING = { kind: "loading" } as const;

type Fetch<A> = (
  hostKey: string,
  sessionId: SessionId,
  throughTurnId: TurnId
) => Promise<{ ok: true; value: A } | { ok: false; error: { message: string } }>;

interface Fetched<A> {
  readonly loaded: Loaded<A>;
  readonly retry: () => void;
}

/**
 * One request per (session, Turn) and attempt; a stale answer is never shown for a newer
 * choice, and `retry` asks again (the answer before it no longer counts).
 */
const useFetched = <A>(
  fetch: Fetch<A>,
  hostKey: string,
  sessionId: SessionId,
  throughTurnId: TurnId
): Fetched<A> => {
  const [attempt, setAttempt] = useState(0);
  const key = `${hostKey}/${sessionId}/${throughTurnId}/${attempt}`;
  const [state, setState] = useState<{ key: string; loaded: Loaded<A> }>({ key, loaded: LOADING });

  useEffect(() => {
    let live = true;

    void fetch(hostKey, sessionId, throughTurnId).then((result) => {
      if (!live) return;
      setState({
        key: `${hostKey}/${sessionId}/${throughTurnId}/${attempt}`,
        loaded: result.ok
          ? { kind: "ready", value: result.value }
          : { kind: "failed", message: result.error.message },
      });
    });

    return () => {
      live = false;
    };
  }, [fetch, hostKey, sessionId, throughTurnId, attempt]);

  return {
    loaded: state.key === key ? state.loaded : LOADING,
    retry: () => setAttempt((n) => n + 1),
  };
};

const fieldsOf = (draft: Plain<AcceptDraft>): Fields => ({
  title: draft.title,
  body: draft.body,
  prTitle: draft.prTitle,
  prBody: draft.prBody,
  turnTitles: draft.turnTitles,
});

export const useAcceptPanel = (session: PanelSession, throughTurnId: TurnId) => {
  const { hostKey, sessionId } = session;
  const key = acceptKey(hostKey, sessionId, throughTurnId);
  const plan = useFetched(fetchPlan, hostKey, sessionId, throughTurnId).loaded;
  const drafting = useFetched(fetchDraft, hostKey, sessionId, throughTurnId);
  const draft = drafting.loaded;
  const prefs = useSettings((s) => s.sessions);
  const repos = usePulls((s) => s.list?.repos);
  const [edits, setEdits] = useState<{ key: string; fields: Fields } | null>(null);
  const [branchEdit, setBranchEdit] = useState<AcceptBranchChoice | null>(null);
  const [perTurn, setPerTurn] = useState(false);
  const [revertLater, setRevertLater] = useState(false);
  const run = useAcceptRun(key);

  const ready = plan.kind === "ready" ? plan.value : null;

  const fields =
    edits?.key === key ? edits.fields : draft.kind === "ready" ? fieldsOf(draft.value) : null;

  const defaultChoice = useMemo(
    () =>
      ready === null
        ? null
        : acceptBranchFor(
            acceptBranchMode(prefs, workspaceKeyOf(hostKey, session.workspaceId)),
            ready,
            branchFromPrompt(session.title, sessionId, prefs.branchPrefix)
          ),
    [ready, prefs, hostKey, session.workspaceId, session.title, sessionId]
  );

  const choice = ready?.worktree === true ? defaultChoice : (branchEdit ?? defaultChoice);
  const repo = ready?.remote ? parseGitHubRemote(ready.remote.url) : null;

  const access =
    repo === null ? undefined : repos?.find((r) => r.repo.toLowerCase() === repoKey(repo));

  const end: AcceptEnd | null =
    ready === null || choice === null
      ? null
      : acceptEnd({
          remote: ready.remote,
          // Without the GitHub client (the Web App) nothing can open the pull request: push.
          repo:
            hasClientCapability("github") && (access?.state === "ok" || access === undefined)
              ? repo
              : null,
          choice,
          current: ready.branch,
          defaultBranch: ready.defaultBranch,
          linked: session.linked,
        });

  const request = (): AcceptRequest | null => {
    if (ready === null || fields === null || choice === null || end === null) return null;

    return {
      sessionId,
      throughTurnId,
      revertLaterTurns: revertLater && ready.laterTurns > 0,
      branch:
        choice.kind === "create"
          ? AcceptBranch.cases.Create.make({ name: choice.name })
          : AcceptBranch.cases.Current.make({}),
      granularity: perTurn && ready.turns.length > 1 ? "per-turn" : "single",
      title: fields.title,
      body: fields.body,
      turnTitles: fields.turnTitles,
      push: end !== "commit",
      pull:
        end === "pull" && repo !== null
          ? {
              repo,
              workspace: { hostKey, workspaceId: session.workspaceId },
              title: fields.prTitle.trim() || fields.title,
              body: fields.prBody,
              draft: false,
            }
          : null,
    };
  };

  const login = access?.login ?? null;
  const current = request();
  const ownedBy = repo?.owner ?? "GitHub";

  const sending: Sent | null =
    current === null || end === null || fields === null || fields.title.trim() === ""
      ? null
      : { request: current, end, account: accountLine(end, login, ownedBy) };

  // A failed run tries again with what the panel holds now, or what it sent if the plan is unread.
  const next = sending ?? (run.value === "failed" ? run.context.sent : null);

  /** ⌘↵ or the footer's button; the run's machine ignores it while running and once done. */
  const submit = async () => {
    if (next !== null) await submitAccept(key, next, acceptPorts(hostKey));
  };

  return {
    plan,
    draft,
    /** Asks the Harness to draft the message again after a refused draft. */
    redraft: drafting.retry,
    fields,
    setFields: (patch: Partial<Fields>) =>
      fields !== null && setEdits({ key, fields: { ...fields, ...patch } }),
    choice,
    setChoice: setBranchEdit,
    perTurn,
    setPerTurn,
    revertLater,
    setRevertLater,
    end,
    /** The footer's account line for what the panel would send now. */
    account: accountLine(end, login, ownedBy),
    run,
    view: panelViewOf(plan, run),
    submit,
    canSubmit: next !== null,
  };
};

export type AcceptPanelState = ReturnType<typeof useAcceptPanel>;

export type { Plain, AcceptPlan };
