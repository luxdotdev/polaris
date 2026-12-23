import { afterEach, describe, expect, test } from "bun:test";
import { SimulatorSupport } from "@polaris/protocol";
import { Schema } from "effect";
import type { RunResult } from "./agentDevice.ts";
import { capped, OUTPUT_CAP } from "./errors.ts";
import { callTool, rpc, textOf } from "./mcp.testing.ts";
import { type Answer, defaultAnswer, disposeAll, ok, setup, UDID } from "./server.testing.ts";

afterEach(disposeAll);

const OTHER_UDID = "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE";

const Listed = Schema.Struct({
  tools: Schema.Array(
    Schema.Struct({
      name: Schema.String,
      description: Schema.String,
      annotations: Schema.Struct({
        readOnlyHint: Schema.Boolean,
        destructiveHint: Schema.Boolean,
        openWorldHint: Schema.Boolean,
      }),
    })
  ),
});

const Initialized = Schema.Struct({ instructions: Schema.String });

const failing = (stderr: string): RunResult => ({ exitCode: 1, stdout: "", stderr });

/** agent-device listing these iOS devices, `true` for booted; other commands as by default. */
const withDevices =
  (devices: ReadonlyArray<readonly [string, boolean]>): Answer =>
  (args) =>
    args[0] === "devices"
      ? ok({
          devices: devices.map(([id, booted]) => ({
            id,
            name: "iPhone 17",
            platform: "ios",
            booted,
          })),
        })
      : defaultAnswer(args);

const opened = async (answer: Answer = defaultAnswer) => {
  const fixture = setup({ answer });
  const { server } = await fixture.open();
  await callTool(server!.url, "simulator_open", { id: UDID });

  return { ...fixture, url: server!.url };
};

describe("the Simulator tools' catalog", () => {
  test("the shared sentence is the server's instructions, not every description", async () => {
    const { open } = setup();
    const { server } = await open();

    const init = await rpc(
      server!.url,
      "initialize",
      { protocolVersion: "2025-11-25" },
      Initialized
    );

    const { tools } = await rpc(server!.url, "tools/list", {}, Listed);

    expect(init.instructions).toContain("Prefer the simulator_* tools over xcrun simctl");
    expect(
      tools.filter((tool) => tool.description.includes("xcrun simctl")).map((t) => t.name)
    ).toEqual(["simulator_open"]);
  });

  test("no tool is destructive, and only simulator_openurl reaches outside the device", async () => {
    const { open } = setup();
    const { server } = await open();
    const { tools } = await rpc(server!.url, "tools/list", {}, Listed);

    expect(tools.some((tool) => tool.annotations.destructiveHint)).toBe(false);
    expect(tools.filter((tool) => tool.annotations.openWorldHint).map((t) => t.name)).toEqual([
      "simulator_openurl",
    ]);
  });
});

describe("the Simulator tools' answers", () => {
  test.each([
    ["simulator_scroll", { direction: "sideways" }, "direction"],
    ["simulator_scroll", { direction: "down", amount: 2 }, "amount"],
    ["simulator_open", { id: UDID, platform: "ios" }, "platform"],
  ] as const)("%s refuses %j naming the field, with a fix", async (tool, input, field) => {
    const { open, calls } = setup();
    const { server } = await open();
    const result = await callTool(server!.url, tool, input);

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(`Invalid input for ${tool}: ${field}`);
    expect(textOf(result)).toContain("\nFix: ");
    expect(calls).toEqual([]);
  });

  test("a snapshot longer than the budget is cut at a line, saying how many lines and what to do", async () => {
    const tree = Array.from({ length: 2_000 }, (_, i) => `@e${i} [button] "Row ${i}"`).join("\n");

    const { url } = await opened((args) =>
      args[0] === "snapshot" ? { exitCode: 0, stdout: tree, stderr: "" } : defaultAnswer(args)
    );

    const said = textOf(await callTool(url, "simulator_snapshot"));
    const kept = said.split("\n\nCut: ")[0]!.split("\n").length;

    expect(said.length).toBeLessThan(OUTPUT_CAP + 200);
    expect(said).toStartWith("@e0 [button]");
    expect(said).toEndWith(
      `Cut: ${2_000 - kept} lines of the tree. Scroll or open a narrower screen, then snapshot again.`
    );
  });

  test.each([
    ["No element matches @e9", "Fix: call simulator_snapshot for fresh refs, then retry."],
    [
      "Device is not booted",
      "Fix: call simulator_open to boot and open the device again, then retry.",
    ],
  ])("agent-device's %j comes back with its fix", async (error, fix) => {
    const { url } = await opened((args) =>
      args[0] === "press" ? failing(error) : defaultAnswer(args)
    );

    const result = await callTool(url, "simulator_tap", { target: "@e9" });

    expect(result.isError).toBe(true);
    expect(textOf(result)).toBe(`${error}\n${fix}`);
  });
});

describe("simulator_open without an id", () => {
  test("opens the only booted device", async () => {
    const { open, calls } = setup({
      answer: withDevices([
        [OTHER_UDID, false],
        [UDID, true],
      ]),
    });

    const { server } = await open();
    const result = await callTool(server!.url, "simulator_open", {});

    expect(textOf(result)).toContain("Opened iPhone 17");
    expect(calls.at(-1)).toContain(UDID);
  });

  test.each([
    ["none is booted", [[UDID, false]], "no device is booted"],
    [
      "two are booted",
      [
        [UDID, true],
        [OTHER_UDID, true],
      ],
      "2 devices are booted",
    ],
  ] as const)("when %s, answers with the ids and opens nothing", async (_, devices, why) => {
    const { open, calls } = setup({ answer: withDevices(devices) });
    const { server } = await open();
    const result = await callTool(server!.url, "simulator_open", {});

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain(why);
    expect(textOf(result)).toContain(`${UDID} · iPhone 17`);
    expect(textOf(result)).toEndWith("Fix: call simulator_open again with one of these ids.");
    expect(calls.some((args) => args[0] === "open")).toBe(false);
  });

  test("reopens the session's own device without listing", async () => {
    const { url, calls } = await opened();
    const again = await callTool(url, "simulator_open", { app: "com.apple.Preferences" });

    expect(textOf(again)).toContain("Opened iPhone 17 with com.apple.Preferences");
    expect(calls.some((args) => args[0] === "devices")).toBe(false);
    expect(calls.at(-1)).toContain(UDID);
  });
});

describe("a call made while another runs", () => {
  test("names the tool to call again, and a failed open heads the next result", async () => {
    const started = Promise.withResolvers<void>();
    const finish = Promise.withResolvers<RunResult>();
    const firstWait = Promise.withResolvers<void>();
    const secondWait = Promise.withResolvers<void>();
    let softWaitCalls = 0;

    const { open } = setup({
      softWait: () => {
        softWaitCalls += 1;

        if (softWaitCalls === 1) return firstWait.promise;

        if (softWaitCalls === 2) return secondWait.promise;

        return new Promise<void>(() => {});
      },
      answer: (args) => {
        if (args[0] !== "open") return defaultAnswer(args);
        started.resolve();

        return finish.promise;
      },
    });

    const { server } = await open();
    const opening = callTool(server!.url, "simulator_open", { id: UDID });
    await started.promise;
    firstWait.resolve();
    await opening;

    const waitingCall = callTool(server!.url, "simulator_tap", { target: "@e1" });
    secondWait.resolve();
    const waiting = await waitingCall;

    expect(textOf(waiting)).toEndWith(
      "Call simulator_open again to wait for it, then call simulator_tap."
    );
    finish.resolve(failing("Simulator failed to boot"));
    const next = await callTool(server!.url, "simulator_list");

    expect(textOf(next)).toStartWith("The earlier simulator_open failed: Simulator failed to boot");
  });
});

describe("the review's send-backs", () => {
  test("simulator_open without an id takes the device the tab shows now, not the one opened before", async () => {
    let tab: string | null = null;

    const { open, calls } = setup({
      shown: () => tab,
      answer: withDevices([
        [UDID, true],
        [OTHER_UDID, true],
      ]),
    });

    const { server } = await open();
    await callTool(server!.url, "simulator_open", { id: UDID });
    tab = OTHER_UDID;
    await callTool(server!.url, "simulator_open", {});

    expect(calls.at(-1)).toContain(OTHER_UDID);
    expect(calls.at(-1)).not.toContain(UDID);
  });

  test("a platform whose listing fails stops simulator_open from picking a device", async () => {
    const { open, calls } = setup({
      support: {
        ios: SimulatorSupport.cases.Ready.make({}),
        android: SimulatorSupport.cases.Ready.make({}),
      },
      androidSdk: "/opt/android-sdk",
      answer: (args) =>
        args[0] === "devices" && args.includes("android")
          ? failing("adb: no permissions")
          : withDevices([[UDID, true]])(args),
    });

    const { server } = await open();
    const result = await callTool(server!.url, "simulator_open", {});

    expect(result.isError).toBe(true);
    expect(textOf(result)).toContain("listing Android devices failed");
    expect(textOf(result)).toEndWith(
      "Fix: call simulator_open with the id of the device to open, from the list above."
    );
    expect(calls.some((args) => args[0] === "open")).toBe(false);
  });

  test("a failing command's long error is cut to the budget and keeps its fix", async () => {
    const error = Array.from({ length: 5_000 }, (_, i) => `frame ${i}: stale ref @e${i}`).join(
      "\n"
    );

    const { url } = await opened((args) =>
      args[0] === "snapshot" ? failing(error) : defaultAnswer(args)
    );

    const said = textOf(await callTool(url, "simulator_snapshot"));

    expect(said.length).toBeLessThan(OUTPUT_CAP + 300);
    expect(said).toContain("lines of agent-device's error. The fix below still applies.");
    expect(said).toEndWith("Fix: call simulator_snapshot for fresh refs, then retry.");
  });

  test("one long line is cut on a code point, never inside a surrogate pair", () => {
    const cut = capped(`${"a".repeat(OUTPUT_CAP - 1)}\u{1F600}${"b".repeat(100)}`, "it", "Next.");

    expect(cut.isWellFormed()).toBe(true);
    expect(cut).toStartWith("a".repeat(OUTPUT_CAP - 1));
  });
});
