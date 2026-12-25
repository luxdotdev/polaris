/**
 * Where each Bash call started (ADR 0011). Claude Code's shell keeps a `cd` from one call to the
 * next, and only its PreToolUse hook says where the shell is as a call starts.
 */
import { realpath } from "node:fs/promises";
import type { HookCallback, Options } from "@anthropic-ai/claude-agent-sdk";
import type { HarnessEvent, OpenOptions } from "../HarnessDriver.ts";

export interface CommandStart {
  readonly cwd: string;
  /** `cwd` resolved before the command ran; null when it couldn't be. */
  readonly realCwd: string | null;
}

/** Calls whose hook ran and whose result hasn't come: past this many, the oldest is unknown. */
const MAX_KEPT = 1024;

/** The item fields of a call that hasn't said where it started, or whose start was forgotten. */
const unknownStart = (cwd: string): CommandStart => ({ cwd, realCwd: null });

export class CommandStarts {
  private readonly starts = new Map<string, CommandStart>();

  constructor(private readonly sessionCwd: string) {}

  started(id: string, start: CommandStart): void {
    this.starts.set(id, start);

    if (this.starts.size > MAX_KEPT) this.starts.delete(this.starts.keys().next().value!);
  }

  of(id: string): CommandStart {
    return this.starts.get(id) ?? unknownStart(this.sessionCwd);
  }

  /** `of`, for the call's last item. */
  take(id: string): CommandStart {
    const start = this.of(id);
    this.starts.delete(id);

    return start;
  }
}

const unresolved = () => null;

interface CommandItems {
  readonly onCommandStart: (id: string, start: CommandStart) => ReadonlyArray<HarnessEvent>;
}

/** Adds a hook that only reads: it holds the call for one path to resolve and answers nothing. */
export const applyCommandStartHook = (
  options: Options,
  session: Pick<OpenOptions, "readOnly">,
  items: CommandItems,
  emit: (events: ReadonlyArray<HarnessEvent>) => void
): void => {
  if (session.readOnly === true) return;

  const onStart: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const { cwd } = input;
    const realCwd = await realpath(cwd).catch(unresolved);
    emit(items.onCommandStart(input.tool_use_id, { cwd, realCwd }));

    return {};
  };

  options.hooks = {
    ...options.hooks,
    PreToolUse: [...(options.hooks?.PreToolUse ?? []), { matcher: "Bash", hooks: [onStart] }],
  };
};
