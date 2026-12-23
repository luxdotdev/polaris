import { describe, expect, test } from "bun:test";
import { SessionId } from "@polaris/protocol";
import type { PermissionMode } from "@polaris/protocol";
import { type PermissionModes, type SheetHost, startCommand } from "./model.ts";
import { permissionChipProps, permissionControl } from "./permissionChoice.ts";
import { startChoicesOf } from "./start.ts";

const host = (hostId: string, capabilities: SheetHost["capabilities"]): SheetHost => ({
  hostId,
  hostName: hostId,
  connected: true,
  state: "connected",
  latencyMs: 4,
  route: null,
  homeDir: null,
  workspaces: [],
  sessions: [],
  forkable: null,
  capabilities,
});

const studio = host("studio", ["session.plan-mode"]);

const pi = host("pi", []);

type Driver = { readonly name: string; readonly permissionModes: ReadonlyArray<PermissionMode> };

const ALL: ReadonlyArray<PermissionMode> = [
  "plan",
  "supervised",
  "auto-edits",
  "auto",
  "full-access",
];

const claude: Driver = { name: "Claude Code", permissionModes: ALL };

/**
 * The new session as `useNewSession` wires it: the permission chip, its taps, and the
 * StartSession the first send dispatches. `on` switches the Host as the workspace sheet does.
 */
const newSession = (harness: Driver = claude, remembered: PermissionModes = {}) => {
  let picked: PermissionModes = {};
  let on = studio;

  const control = () =>
    permissionControl({
      host: on,
      harness,
      picked,
      remembered,
      setPicked: (next) => {
        picked = next;
      },
    });

  return {
    chip: () => permissionChipProps(control()),
    note: () => control().note,
    /** Taps the chip's option for `mode`; only an offered one can be tapped. */
    tap: (mode: PermissionMode) => {
      const chip = permissionChipProps(control());
      const offered = chip.options.find((o) => o.mode === mode);

      if (offered === undefined) throw new Error(`${mode} isn't offered on ${on.hostId}`);
      chip.onPick(offered.mode);
    },
    moveTo: (next: SheetHost) => {
      on = next;
    },
    send: () => {
      const choices = startChoicesOf({
        sessionId: SessionId.make("s1"),
        target: { hostId: on.hostId, workspaceId: "w1" },
        host: on,
        choice: {
          harness: "claude",
          chosen: { command: { model: null, effort: null, daybreak: false } },
        },
        permission: control(),
        prompt: "Fix the relay",
        newWorktree: false,
        attachments: [],
      });

      const command = choices === null ? null : startCommand(choices);

      return command !== null && "permissionMode" in command ? command.permissionMode : null;
    },
  };
};

describe("the permission chip's pick reaches StartSession", () => {
  test.each(["full-access", "plan", "supervised"] as const)(
    "tapping %s on the chip is the mode the session starts in",
    (mode) => {
      const session = newSession();

      session.tap(mode);

      expect([session.chip().mode, session.send()]).toEqual([mode, mode]);
    }
  );

  test("untouched, a session starts in auto", () => {
    expect(newSession().send()).toBe("auto");
  });

  test("a Host without plan mode doesn't offer it, and its remembered plan starts supervised", () => {
    const session = newSession(claude, { pi: "plan" });

    session.moveTo(pi);

    expect(session.chip().options.map((o) => o.mode)).not.toContain("plan");
    expect(session.send()).toBe("supervised");
  });

  test("a pick made on another Host doesn't carry over", () => {
    const session = newSession();

    session.tap("full-access");
    session.moveTo(pi);

    expect(session.send()).toBe("auto");
  });

  test("each Host keeps the mode picked on it through a pick on another Host", () => {
    const session = newSession();

    session.tap("supervised");
    session.moveTo(pi);
    session.tap("full-access");
    session.moveTo(studio);

    expect([session.chip().mode, session.send()]).toEqual(["supervised", "supervised"]);

    session.moveTo(pi);

    expect([session.chip().mode, session.send()]).toEqual(["full-access", "full-access"]);
  });

  test("a Harness that can't keep the remembered mode starts on auto edits, and says so", () => {
    const codex: Driver = { name: "Codex", permissionModes: ["auto-edits", "full-access"] };
    const session = newSession(codex, { studio: "plan" });

    expect([session.send(), session.note()]).toEqual([
      "auto-edits",
      "Codex can't plan before editing, so this session starts on auto edits.",
    ]);

    session.tap("full-access");
    expect(session.send()).toBe("full-access");
  });
});
