/**
 * Why a new session's Send is off, as the line beside the composer shows it in both layouts, and the
 * StartSession choices the first send carries. Pure: `useNewSession` and the screen call these.
 */
import { type SessionId, type ConnectionState, WorkspaceId } from "@polaris/protocol";
import type { AttachmentId } from "@polaris/protocol";
import type { SheetHost, StartChoices, Target } from "./model.ts";
import type { PermissionChoice } from "./permissionModes.ts";
import type { ModelView } from "./selection/index.ts";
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
  if (choice.load.kind === "failed") return `Couldn't check harnesses: ${choice.load.message}`;

  if (choice.load.kind === "loading") return "Checking harnesses…";

  if (choice.harness === null) return "No harness is ready on this host";
  const chosen = choice.load.options.find((o) => o.kind === choice.harness);

  if (chosen !== undefined && !chosen.startable) return `${chosen.name} can't start yet`;

  return choice.awaitingModel ? "Checking models…" : null;
};

/** Why Send is off ("" when the prompt is only empty); null when it can send. */
export const sendBlocker = (
  host: SheetHost | null,
  prompt: string,
  choice: Choice,
  staging: boolean
): string | null => {
  if (host === null) return "Add a workspace on the Mac first";

  if (!host.connected) return awayLine(host);

  const harness = harnessBlocker(choice);

  if (harness !== null) return harness;

  if (staging) return "Attaching files…";

  return prompt.trim() === "" ? "" : null;
};

export type Blocker =
  /** The picked Host isn't connected: its state, and the workspace sheet to pick another. */
  | { readonly kind: "host"; readonly line: string }
  /** The chosen Harness can't start: the Desktop App's `SetupNote`, with Check again. */
  | { readonly kind: "setup"; readonly line: string; readonly detail: string | null }
  /** No Harness is ready on the Host: the line, with Check again. */
  | { readonly kind: "none-ready"; readonly line: string }
  /** The Host's Harnesses couldn't be checked (refused or timed out): the reason, with Check again. */
  | { readonly kind: "failed"; readonly line: string }
  | { readonly kind: "line"; readonly line: string };

/** What sits beside the composer while Send is off; null when it can send or the prompt is empty. */
export const blockerOf = (input: {
  readonly host: SheetHost | null;
  readonly choice: Choice;
  readonly why: string | null;
}): Blocker | null => {
  const { host, choice, why } = input;

  if (why === null || why === "") return null;

  if (host !== null && !host.connected) return { kind: "host", line: why };

  if (choice.load.kind === "failed") return { kind: "failed", line: why };

  if (choice.load.kind !== "loaded") return { kind: "line", line: why };

  if (choice.harness === null)
    return { kind: "none-ready", line: `No harness is ready on ${host?.hostName ?? "this host"}` };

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
    readonly chosen: Pick<ModelView, "model" | "effort"> | null;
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
    model: chosen.model?.id ?? null,
    effort: chosen.model === null ? null : chosen.effort,
    prompt: input.prompt,
    newWorktree: input.newWorktree,
    permissionMode: input.permission.mode,
    capabilities: input.host?.capabilities ?? [],
    attachments: input.attachments,
  };
};
