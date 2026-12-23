/**
 * Why a new session's Send is off, as the line beside the composer shows it in both layouts, and the
 * StartSession choices the first send carries. Pure: `useNewSession` and the screen call these.
 */
import {
  type SessionId,
  type ConnectionState,
  type Workspace,
  WorkspaceId,
} from "@polaris/protocol";
import type { AttachmentId } from "@polaris/protocol";
import { MISSING_WORKSPACE } from "../home/model/format.ts";
import { forkBlocker, ForkView } from "./forkSource.ts";
import type { SheetHost, StartChoices, Target } from "./model.ts";
import type { PermissionChoice } from "./permissionModes.ts";
import type { ModelView } from "./selection/index.ts";
import { StartView } from "./startView.ts";
import type { HarnessChoice } from "./useSelection.ts";

type Choice = Pick<HarnessChoice, "load" | "harness" | "awaitingModel">;

/** A Host that isn't connected, by its Connection State (the Review gate's words). */
const AWAY: Readonly<Record<Exclude<ConnectionState, "connected">, (host: string) => string>> = {
  reconnecting: (host) => `Can't reach ${host}. Reconnecting…`,
  offline: (host) => `${host} is offline`,
  "needs-attention": (host) => `${host} needs attention`,
};

const awayLine = (host: SheetHost) =>
  host.state === "connected" ? `${host.hostName} isn't connected` : AWAY[host.state](host.hostName);

/** The Harness's state as one sentence while nothing can start; null once one can. */
const harnessBlocker = (choice: Choice): string | null => {
  if (choice.load.kind !== "loaded") return "Checking harnesses…";
  const chosen = choice.load.options.find((o) => o.kind === choice.harness);

  if (chosen !== undefined && !chosen.startable) return `${chosen.name} can't start yet`;

  return choice.awaitingModel ? "Checking models…" : null;
};

type Place = Pick<Workspace, "missing"> | null;

/** Nothing can start in a folder that isn't there, as the Desktop App's chip menu has it. */
const folderGone = (host: SheetHost | null, workspace: Place) =>
  host?.connected === true && workspace?.missing === true;

/** Why Send is off ("" when the prompt is only empty); null when it can send. */
export const sendBlocker = (
  host: SheetHost | null,
  workspace: Place,
  prompt: string,
  choice: Choice,
  staging: boolean,
  view: StartView,
  fork: ForkView = ForkView.Off()
): string | null => {
  if (folderGone(host, workspace) && !StartView.$is("Starting")(view)) return MISSING_WORKSPACE;

  const reason = StartView.$match(view, {
    NoWorkspace: () => "Add a workspace on the Mac first",
    HostAway: ({ hostName }) => (host === null ? `${hostName} isn't connected` : awayLine(host)),
    Checking: () => "Checking harnesses…",
    CheckFailed: ({ message }) => `Couldn't check harnesses: ${message}`,
    NotReady: () => "No harness is ready on this host",
    Starting: () => "Starting…",
    Ready: () => forkBlocker(fork, choice.harness) ?? harnessBlocker(choice),
  });

  if (reason !== null) return reason;

  if (staging) return "Attaching files…";

  // A fork may start without a prompt, as on the Desktop App.
  return prompt.trim() === "" && ForkView.$is("Off")(fork) ? "" : null;
};

export type Blocker =
  /** The picked Host isn't connected: its state, and the workspace sheet to pick another. */
  | { readonly kind: "host"; readonly line: string }
  /** The Workspace's folder is gone: the workspace sheet to pick another. */
  | { readonly kind: "workspace"; readonly line: string }
  /** The chosen Harness can't start: the Desktop App's `SetupNote`, with Check again. */
  | { readonly kind: "setup"; readonly line: string; readonly detail: string | null }
  /** No Harness is ready on the Host: the line, with Check again. */
  | { readonly kind: "none-ready"; readonly line: string }
  /** The Host's Harnesses couldn't be checked (refused or timed out): the reason, with Check again. */
  | { readonly kind: "failed"; readonly line: string }
  /** "Fork a turn" has no Turn yet: its row under the cards says so while the keyboard is down. */
  | { readonly kind: "fork"; readonly line: string }
  | { readonly kind: "line"; readonly line: string };

/** What sits beside the composer while Send is off; null when it can send or the prompt is empty. */
export const blockerOf = (input: {
  readonly host: SheetHost | null;
  readonly workspace: Place;
  readonly choice: Choice;
  readonly why: string | null;
  readonly fork?: ForkView;
}): Blocker | null => {
  const { host, workspace, choice, why, fork = ForkView.Off() } = input;

  if (why === null || why === "") return null;

  if (host !== null && !host.connected) return { kind: "host", line: why };

  if (folderGone(host, workspace)) return { kind: "workspace", line: why };

  if (choice.load.kind === "failed") return { kind: "failed", line: why };

  if (choice.load.kind !== "loaded") return { kind: "line", line: why };

  if (choice.harness === null)
    return { kind: "none-ready", line: `No harness is ready on ${host?.hostName ?? "this host"}` };

  if (forkBlocker(fork, choice.harness) !== null)
    return { kind: ForkView.$is("Ready")(fork) ? "line" : "fork", line: why };

  const option = choice.load.options.find((o) => o.kind === choice.harness);

  if (option === undefined || option.startable) return { kind: "line", line: why };
  const notReady = choice.load.notReady.find((h) => h.kind === choice.harness);

  return {
    kind: "setup",
    line: `${option.name} can't start yet.`,
    detail: notReady?.remedy ?? null,
  };
};

/** The first send's choices: where, the Harness and the Model it starts on, and the chip's mode. */
export const startChoicesOf = (input: {
  readonly sessionId: SessionId;
  readonly target: Target;
  readonly host: SheetHost | null;
  /** The Harness and its Model, as the chip shows them. */
  readonly choice: Pick<HarnessChoice, "harness"> & {
    readonly chosen: Pick<ModelView, "command"> | null;
  };
  readonly permission: Pick<PermissionChoice, "mode">;
  readonly prompt: string;
  readonly newWorktree: boolean;
  readonly attachments: ReadonlyArray<AttachmentId>;
}): StartChoices | null => {
  const { harness, chosen } = input.choice;

  if (harness === null || chosen === null) return null;

  return {
    sessionId: input.sessionId,
    workspaceId: WorkspaceId.make(input.target.workspaceId),
    harness,
    ...chosen.command,
    prompt: input.prompt,
    newWorktree: input.newWorktree,
    permissionMode: input.permission.mode,
    capabilities: input.host?.capabilities ?? [],
    attachments: input.attachments,
  };
};
