import { describe, expect, test } from "bun:test";
import type { ConnectionState } from "@polaris/protocol";
import { ForkView } from "./forkSource.ts";
import type { HarnessOption, NotReadyHarness } from "./harness.ts";
import type { SheetHost } from "./model.ts";
import { startViewOf } from "./startView.ts";
import { blockerOf, sendBlocker } from "./start.ts";
import type { HarnessLoad } from "./selection/index.ts";

const host = (state: ConnectionState = "connected"): SheetHost => ({
  hostId: "studio",
  hostName: "vega-studio",
  connected: state === "connected",
  state,
  latencyMs: 4,
  route: null,
  homeDir: null,
  workspaces: [],
  sessions: [],
  forkable: null,
  capabilities: [],
});

const option = (kind: string, name: string, status: HarnessOption["status"]): HarnessOption => ({
  kind,
  name,
  status,
  startable: status === "ready" || status === "unknown",
  permissionModes: [],
});

const signIn: NotReadyHarness = {
  kind: "codex",
  reason: "Codex · needs sign-in",
  remedy: "Run codex login on vega-studio.",
  docsUrl: null,
};

const loaded = (options: ReadonlyArray<HarnessOption>): HarnessLoad => ({
  kind: "loaded",
  options,
  notReady: [signIn],
});

const blocker = (
  on: SheetHost,
  load: HarnessLoad,
  harness: string | null,
  staging = false,
  workspace: { readonly missing: boolean } | null = null,
  fork: ForkView = ForkView.Off()
) => {
  const choice = { load, harness, awaitingModel: false };

  const view = startViewOf({ host: on, load, loadedFor: on.hostId, harness, busy: false });

  return blockerOf({
    host: on,
    workspace,
    choice,
    why: sendBlocker(on, workspace, "Fix the relay", choice, staging, view, fork),
    fork,
  });
};

describe("a blocked Send says why beside the composer", () => {
  test("a chosen Harness that needs sign-in shows its setup, to check again after", () => {
    const options = [
      option("claude", "Claude Code", "ready"),
      option("codex", "Codex", "needs-sign-in"),
    ];

    expect(blocker(host(), loaded(options), "codex")).toEqual({
      kind: "setup",
      line: "Codex can't start yet.",
      detail: "Run codex login on vega-studio.",
    });
  });

  test.each([
    ["reconnecting", "Can't reach vega-studio. Reconnecting…"],
    ["offline", "vega-studio is offline"],
    ["needs-attention", "vega-studio needs attention"],
  ] as const)("a picked Host gone %s names its state, ready cards or not", (state, line) => {
    const ready = loaded([option("claude", "Claude Code", "ready")]);

    expect(blocker(host(state), ready, "claude")).toEqual({ kind: "host", line });
  });

  test("nothing starts in a workspace whose folder is gone, unless its Host is away too", () => {
    const ready = loaded([option("claude", "Claude Code", "ready")]);
    const gone = { missing: true };

    expect([
      blocker(host(), ready, "claude", false, gone),
      blocker(host("offline"), ready, "claude", false, gone),
    ]).toEqual([
      { kind: "workspace", line: "Folder not found · background work paused" },
      { kind: "host", line: "vega-studio is offline" },
    ]);
  });

  test("a fork in a workspace whose folder is gone names the folder before its own reason", () => {
    const ready = loaded([option("claude", "Claude Code", "ready")]);
    const fork = ForkView.ChooseSession();

    expect([
      blocker(host(), ready, "claude", false, { missing: true }, fork),
      blocker(host("offline"), ready, "claude", false, { missing: true }, fork),
      blocker(host(), ready, "claude", false, { missing: false }, fork),
    ]).toEqual([
      { kind: "workspace", line: "Folder not found · background work paused" },
      { kind: "host", line: "vega-studio is offline" },
      { kind: "fork", line: "Choose a turn to fork" },
    ]);
  });

  test("every other reason Send is off is shown as a line; a failed check offers Check again", () => {
    const ready = loaded([option("claude", "Claude Code", "ready")]);

    expect([
      blocker(host(), { kind: "loading" }, null),
      blocker(host(), { kind: "failed", message: "timed out" }, null),
      blocker(host(), loaded([option("codex", "Codex", "needs-sign-in")]), null),
      blocker(host(), ready, "claude", true),
    ]).toEqual([
      { kind: "line", line: "Checking harnesses…" },
      { kind: "failed", line: "Couldn't check harnesses: timed out" },
      { kind: "none-ready", line: "No harness is ready on vega-studio" },
      { kind: "line", line: "Attaching files…" },
    ]);
  });

  test("an empty prompt is the only blocked Send with nothing beside it", () => {
    const ready = loaded([option("claude", "Claude Code", "ready")]);
    const choice = { load: ready, harness: "claude", awaitingModel: false };
    const view = startViewOf({ host: host(), ...choice, loadedFor: host().hostId, busy: false });
    const why = sendBlocker(host(), null, "  ", choice, false, view);

    expect(why).toBe("");
    expect(blockerOf({ host: host(), workspace: null, choice, why })).toBeNull();
  });
});
