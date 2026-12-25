import { expect, test } from "bun:test";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { DomainEvent, WorkspaceId } from "@polaris/protocol";
import { McpBinding } from "../binding.ts";
import { Deferred, Effect } from "effect";
import type { DesktopSnapshot } from "@polaris/protocol";
import { newTempDir, removeTempDir } from "../../platform/tempDir.testing.ts";
import { availableConstellationTools } from "../tools/index.ts";
import { fakeCommands, leadBinding, workerBinding } from "../testing.ts";
import { session as fixtureSession } from "../../constellation/delivery/testing.ts";
import { sweepingEvents } from "../../constellation/sweeps/testing.ts";
import { CID, LEAD } from "../../engine/constellation.testing.ts";
import { EventStore } from "../../store/EventStore.ts";
import { heldFromPairs } from "../sessions/pairs.ts";
import { attachInspectionTools, viewOutline } from "./catalog.ts";
import { DesktopInspection } from "./relay.ts";
import { recentDaemonLogs } from "./logs.ts";

const plainBinding = McpBinding.cases.Plain.make({
  sessionId: leadBinding.sessionId,
  constellationId: leadBinding.constellationId,
  workspaceId: WorkspaceId.make("workspace"),
});

test("Developer Mode adds inspection for every role; switching off removes it and denies cached calls", async () => {
  const commands = fakeCommands().commands;
  let enabled = false;

  attachInspectionTools(commands, {
    enabled: Effect.sync(() => enabled),
    logs: () => Effect.die("off must not read logs"),
    snapshot: () => Effect.succeed({ capturedAt: 1, windows: [] }),
    held: () => Effect.succeed(null),
  });

  for (const binding of [plainBinding, leadBinding, workerBinding]) {
    const list = () => availableConstellationTools(binding, commands);
    expect((await list()).map((tool) => tool.name)).not.toContain("desktop_view");
    expect((await list()).map((tool) => tool.name)).toContain("sessions");
    enabled = true;
    const tools = await list();
    expect(tools.map((tool) => tool.name)).toContain("daemon_logs");
    const view = tools.find((tool) => tool.name === "desktop_view")!;
    expect((await view.call({})).content[0]?.text).toBe("No Desktop App windows are open.");
    enabled = false;
    expect((await list()).map((tool) => tool.name)).not.toContain("daemon_logs");
    expect((await view.call({})).isError).toBe(true);
    expect((await tools.find((tool) => tool.name === "daemon_logs")!.call({})).isError).toBe(true);
  }
});

test("daemon_logs reads only recent stdout or stderr lines and scrubs credentials", async () => {
  const root = newTempDir("inspection-logs-");

  try {
    writeFileSync(
      join(root, "daemon.out.log"),
      "old line\nready\ntoken=private-value\nlast line\n"
    );
    writeFileSync(join(root, "daemon.err.log"), "old error\nlatest error\n");
    const commands = fakeCommands().commands;

    attachInspectionTools(commands, {
      enabled: Effect.succeed(true),
      logs: (lines, stream) => recentDaemonLogs(root, lines, stream),
      snapshot: () => Effect.succeed({ capturedAt: 1, windows: [] }),
      held: () => Effect.succeed(null),
    });

    const log = (await availableConstellationTools(workerBinding, commands)).find(
      (tool) => tool.name === "daemon_logs"
    )!;

    const result = await log.call({ lines: 2 });

    expect(result.isError).not.toBe(true);
    expect(result.content[0]?.text).toBe("token=[redacted]\nlast line");
    expect(result.content[0]?.text).not.toContain("private-value");
    expect(result.content[0]?.text).not.toContain("old line");
    expect((await log.call({ lines: 1, stream: "stderr" })).content[0]?.text).toBe("latest error");
    expect((await log.call({ lines: 201 })).isError).toBe(true);
    expect((await log.call({ path: "/arbitrary/file" })).isError).toBe(true);
  } finally {
    removeTempDir(root);
  }
});

test("log reads cap their suffix and handle missing or empty service logs", async () => {
  const root = newTempDir("inspection-logs-");

  try {
    expect(await Effect.runPromise(recentDaemonLogs(root, 50, "stdout"))).toBe("No log file yet.");
    writeFileSync(join(root, "daemon.out.log"), "");
    expect(await Effect.runPromise(recentDaemonLogs(root, 50, "stdout"))).toBe("No recent lines.");
    writeFileSync(join(root, "daemon.out.log"), "old".repeat(30000) + "\nrecent\n");
    expect(await Effect.runPromise(recentDaemonLogs(root, 50, "stdout"))).toBe("recent");
    writeFileSync(join(root, "daemon.out.log"), "x".repeat(90000) + "\n");
    const clipped = await Effect.runPromise(recentDaemonLogs(root, 1, "stdout"));

    expect(clipped).toStartWith("Showing the last 12000 characters of the newest line");
    expect(clipped.split("\n")[1]).toBe("x".repeat(12000));
    writeFileSync(join(root, "daemon.out.log"), `${"y".repeat(5000)}\n`.repeat(4));
    const lines = await Effect.runPromise(recentDaemonLogs(root, 4, "stdout"));

    // Whole lines are dropped from the oldest, and the cut is named.
    expect(lines.split("\n")[0]).toBe(
      "Showing the last 2 of 4 lines; the text is capped at 12000 characters."
    );
    expect(lines.split("\n").slice(1)).toEqual(["y".repeat(5000), "y".repeat(5000)]);
  } finally {
    removeTempDir(root);
  }
});

test("a pair's worker of running paired Sweeps reads neither the Desktop App's view nor the Daemon's logs, even from a cached catalog", async () => {
  await Effect.runPromise(
    Effect.gen(function* () {
      const store = yield* EventStore;
      const commands = fakeCommands().commands;

      attachInspectionTools(commands, {
        enabled: Effect.succeed(true),
        logs: () => Effect.succeed("ready"),
        snapshot: () => Effect.succeed({ capturedAt: 1, windows: [] }),
        held: heldFromPairs(store),
      });

      const cached = yield* Effect.promise(() =>
        availableConstellationTools(workerBinding, commands)
      );

      const answers = (name: string) =>
        Effect.promise(() => cached.find((tool) => tool.name === name)!.call({}));

      expect((yield* answers("desktop_view")).isError).not.toBe(true);
      expect((yield* answers("daemon_logs")).content[0]?.text).toContain("ready");

      // The session becomes the worker of SR-1 while SR's pairs sweep.
      yield* store.commit({
        commandId: null,
        decide: () =>
          Effect.succeed([
            DomainEvent.cases.SessionCreated.make({
              session: fixtureSession(workerBinding.sessionId),
            }),
            DomainEvent.cases.SessionCreated.make({ session: fixtureSession(LEAD) }),
            ...sweepingEvents(workerBinding.sessionId),
          ]),
      });

      for (const [name, what] of [
        ["desktop_view", "the Desktop App's view"],
        ["daemon_logs", "the Daemon's logs"],
      ] as const) {
        const refused = yield* answers(name);

        expect(refused.isError).toBe(true);
        expect(refused.content[0]?.text).toContain("E-SWEEP-INDEPENDENT");
        expect(refused.content[0]?.text).toContain(
          `works alone until SR settles: it can't read ${what}.`
        );
        expect(refused.content[0]?.text).not.toContain("windows");
      }

      // The Lead of that Constellation is no pair.
      const lead = yield* Effect.promise(() =>
        availableConstellationTools(
          McpBinding.cases.Plain.make({
            sessionId: LEAD,
            constellationId: workerBinding.constellationId,
            workspaceId: WorkspaceId.make("workspace"),
          }),
          commands
        )
      );

      const asLead = (name: string) =>
        Effect.promise(() => lead.find((tool) => tool.name === name)!.call({}));

      // The view can show a pair's Turns, so it waits for the Round; the logs hold none (V-403).
      expect((yield* asLead("desktop_view")).content[0]?.text).toContain(
        "SR's paired Sweeps are running, and the Desktop App's view can show their Turns"
      );
      expect((yield* asLead("daemon_logs")).content[0]?.text).toContain("ready");

      yield* store.commit({
        commandId: null,
        decide: (model) =>
          Effect.succeed([
            DomainEvent.cases.ConstellationStateChanged.make({
              constellationId: CID,
              revision: model.constellations.get(CID)!.graph.revision + 1,
              state: "archived",
            }),
          ]),
      });

      expect((yield* asLead("desktop_view")).content[0]?.text).toBe(
        "No Desktop App windows are open."
      );
    }).pipe(Effect.provide(EventStore.layerSqlite(":memory:")))
  );
});

test("turning Developer Mode off during a snapshot drops the pending result", async () => {
  const commands = fakeCommands().commands;
  let enabled = true;
  const result = Effect.runSync(Deferred.make<DesktopSnapshot>());
  const started = Effect.runSync(Deferred.make<void>());
  attachInspectionTools(commands, {
    enabled: Effect.sync(() => enabled),
    logs: () => Effect.succeed(""),
    snapshot: () => Effect.andThen(Deferred.succeed(started, undefined), Deferred.await(result)),
    held: () => Effect.succeed(null),
  });

  const tool = (await availableConstellationTools(workerBinding, commands)).find(
    (tool) => tool.name === "desktop_view"
  )!;

  const pending = tool.call({});
  await Effect.runPromise(Deferred.await(started));
  enabled = false;
  const title = "Pending snapshot marker";
  await Effect.runPromise(
    Deferred.succeed(result, {
      capturedAt: 999,
      windows: [desktopWindow(title, true, "main")],
    })
  );
  const answer = await pending;
  expect(answer.isError).toBe(true);
  expect(answer.structuredContent).toMatchObject({ findings: [{ code: "E-DEVELOPER-MODE" }] });
  expect(JSON.stringify(answer)).not.toContain(title);
});

const desktopWindow = (title: string, focused: boolean, view: string) => ({
  id: title.length,
  title,
  focused,
  bounds: { x: 0, y: 0, width: 1440, height: 900 },
  view,
});

test("desktop_view is an outline, focused window first, dropping whole windows past the cap and naming them (ENG-1238)", () => {
  const outline = viewOutline({
    capturedAt: 1,
    windows: [
      desktopWindow("Settings", false, "dialog [Settings]\n tab selected=true: General"),
      desktopWindow("Polaris", true, "main\n button [New agent session]"),
    ],
  });

  expect(outline).toBe(
    [
      'Window "Polaris" · focused · 1440×900',
      "main",
      " button [New agent session]",
      'Window "Settings" · 1440×900',
      "dialog [Settings]",
      " tab selected=true: General",
    ].join("\n")
  );

  const wide = "x".repeat(9000);

  const cut = viewOutline({
    capturedAt: 1,
    windows: [
      desktopWindow("Polaris", true, wide),
      desktopWindow("Review", false, wide),
      desktopWindow("Logs", false, wide),
    ],
  });

  expect(cut.length).toBeLessThanOrEqual(16_000);
  expect(cut).toStartWith('Window "Polaris" · focused');
  expect(cut).toEndWith('… 2 more windows not shown: "Review", "Logs".');
});

test("desktop_view without a Desktop App asks the agent to have the user open one (ENG-1238)", async () => {
  const commands = fakeCommands().commands;

  attachInspectionTools(commands, {
    enabled: Effect.succeed(true),
    logs: () => Effect.die("not read"),
    snapshot: (sessionId) =>
      Effect.scoped(Effect.flatMap(DesktopInspection, (relay) => relay.snapshot(sessionId))).pipe(
        Effect.provide(DesktopInspection.layer)
      ),
    held: () => Effect.succeed(null),
  });

  const view = (await availableConstellationTools(workerBinding, commands)).find(
    (tool) => tool.name === "desktop_view"
  )!;

  const result = await view.call({});

  expect(result.isError).toBe(true);
  expect(result.content[0]?.text).toContain(
    "Ask the user to open the Polaris Desktop App on this Host, then call again."
  );
  expect(result.content[0]?.text).not.toContain("Next:");
});
