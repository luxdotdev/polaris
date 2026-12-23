import { describe, expect, test } from "bun:test";
import { LanguageRuntime } from "@polaris/protocol";
import { statusView } from "./model.ts";
import {
  TS,
  downloading,
  file,
  input,
  missingPython,
  running,
  runtimes,
  trust,
} from "./fixtures.testing.ts";

const ids = (view: ReturnType<typeof statusView>) => view.actions.map((action) => action.id);

describe("language status pill", () => {
  test("ready with the project's TypeScript: a filled mark and just the language", () => {
    const view = statusView(input({ trust: trust("trusted", "project") }));

    expect(view).toMatchObject({ kind: "ready", mark: "filled", pill: "TypeScript" });
    expect(view.title).toBe("TypeScript is ready");
    expect(view.facts.map((fact) => [fact.label, fact.value, fact.note])).toEqual([
      ["TypeScript", "7.0.2", "from this project"],
      ["Server", "TypeScript native server", "up 14m"],
      ["Host", "Vega Studio", undefined],
      ["Trust", "You trust polaris", undefined],
    ]);
    expect(ids(view)).toEqual(["restart", "use-bundled", "show-log", "settings"]);
    expect(view.actions[1]?.hint).toBe("7.0.2");
  });

  test("project TypeScript 6 names tsserver's server, and the bundled selection TypeScript 7", () => {
    const selected = trust("trusted", "project", "6.0.3");
    const legacy = { ...selected, wouldRun: { ...selected.wouldRun, native: false } };

    const server = (status: typeof selected) =>
      statusView(input({ trust: status })).facts.find((fact) => fact.label === "Server")?.value;

    expect(server(legacy)).toBe("typescript-language-server");
    expect(server(trust("trusted", "bundled"))).toBe("typescript-go 7.0.2");
  });

  test("bundled because polaris isn't trusted: hollow, and Trust leads the actions", () => {
    const view = statusView(input({ trust: trust("declined", "bundled") }));

    expect(view).toMatchObject({ kind: "bundled", mark: "hollow", pill: "TypeScript · bundled" });
    expect(view.title).toBe("TypeScript is ready, bundled");
    expect(view.why).toContain("You haven't trusted polaris, so its own TypeScript 7.0.2");
    expect(view.facts[0]).toMatchObject({ value: "7.0.2", note: "bundled" });
    expect(view.facts.at(-1)).toMatchObject({ label: "Trust", value: "Not now" });
    expect(ids(view)).toEqual(["trust", "restart", "show-log", "settings"]);
    expect(view.actions[0]?.label).toBe("Trust polaris…");
  });

  test("bundled with no project TypeScript is running as intended", () => {
    const view = statusView(input({ trust: trust("undecided", "bundled", null) }));

    expect(view).toMatchObject({ kind: "ready", mark: "filled", pill: "TypeScript" });
  });

  test("trusted but switched to bundled offers the project's TypeScript back", () => {
    const view = statusView(input({ trust: trust("trusted", "bundled") }));

    expect(view.kind).toBe("bundled");
    expect(view.why).toContain("You chose the bundled TypeScript for polaris");
    expect(ids(view)[0]).toBe("use-project");
  });

  test("setting up while checking, then downloading with progress", () => {
    const checking = statusView(input({ file: file({ phase: "checking" }), runtimes: [] }));

    expect(checking).toMatchObject({
      kind: "setting-up",
      mark: "hollow",
      pill: "TypeScript · setting up",
      title: "Setting up TypeScript",
    });
    expect(checking.why).toBe(
      "Checking language tools on Vega Studio. Highlighting works meanwhile."
    );

    const view = statusView(
      input({ file: file({ phase: "checking" }), runtimes: [], tools: downloading })
    );

    expect(view.why).toBe("Downloading its Node to Vega Studio. Highlighting works meanwhile.");
    expect(view.progress).toEqual({
      tool: "node 24.18.0",
      fraction: 18 / 46,
      amount: "18 of 46 MB",
    });
  });

  test("a starting server is still setting up and links its log", () => {
    const view = statusView(input({ runtimes: [running(runtimes.starting)] }));

    expect(view.kind).toBe("setting-up");
    expect(ids(view)).toEqual(["show-log"]);
  });

  test("a missing Prerequisite shows the catalog's commands for its Host and Check again", () => {
    const view = statusView(
      input({
        language: "Python",
        file: file({ providers: [missingPython], contexts: {} }),
        runtimes: [],
        host: "Raspberry Pi 4",
        hostInSentence: "Raspberry Pi 4",
      })
    );

    expect(view).toMatchObject({
      kind: "prerequisite",
      mark: "hollow",
      pill: "Python · needs python3",
      title: "Python needs python3 >=3.9",
      commandHost: "Raspberry Pi 4",
    });
    // The catalog's commands for this Host's platform only (macOS here, not apt).
    expect(view.commands.map((c) => c.label)).toEqual(["uv", "Homebrew"]);
    expect(view.why).toContain("Polaris doesn't install it.");
    expect(ids(view)).toEqual(["check-again", "settings"]);
  });

  test("three crashes: the failed mark, stderr and Restart then Show log", () => {
    const view = statusView(input({ runtimes: [running(runtimes.crashed())] }));

    expect(view).toMatchObject({
      kind: "crashed",
      mark: "failed",
      tone: "failed",
      pill: "TypeScript · stopped",
      title: "TypeScript stopped",
      stderr: "Allocation failed",
    });
    expect(view.why).toContain("crashed 3 times in 2 minutes");
    expect(ids(view)).toEqual(["restart", "show-log"]);
    expect(view.actions[0]?.label).toBe("Restart TypeScript server");
  });

  test("a crash with empty stderr says so instead of pointing at the log", () => {
    const view = statusView(input({ runtimes: [running(runtimes.crashed(""))] }));

    expect(view.stderr).toBeNull();
    expect(view.why).toContain("It wrote nothing to stderr.");
  });

  test("a stopped server retains its last log message without stderr or an open log tab", () => {
    const runtime = LanguageRuntime.cases.Stopped.make({
      reason: "crash-budget",
      failure: { attempts: 3, stderr: "", lastLogLine: "Project configuration rejected" },
    });

    const view = statusView(input({ runtimes: [running(runtime)] }));

    expect(view.stderr).toBe("Project configuration rejected");
    expect(view.why).toContain("The last error is in the log.");
    expect(ids(view)).toEqual(["restart", "show-log"]);
  });

  test("an idle stop is hollow, never the failed hue", () => {
    const view = statusView(input({ runtimes: [running(runtimes.idle)] }));

    expect(view).toMatchObject({ kind: "stopped", mark: "hollow", pill: "TypeScript · stopped" });
  });

  test("a crashing server between restarts reads restarting", () => {
    const view = statusView(input({ runtimes: [running(runtimes.failed)] }));

    expect(view).toMatchObject({ kind: "restarting", pill: "TypeScript · restarting" });
  });

  test("awaiting Trust asks for it", () => {
    const view = statusView(input({ runtimes: [running(runtimes.awaitingTrust)] }));

    expect(view).toMatchObject({ kind: "trust", pill: "TypeScript · needs Trust" });
    expect(ids(view)).toEqual(["trust", "show-log"]);
  });

  test("downloads turned off read not downloaded, with the setting", () => {
    const view = statusView(
      input({
        file: file({
          phase: "failed",
          failure: { reason: "not-installed", message: "off" },
          contexts: {},
        }),
        runtimes: [],
      })
    );

    expect(view).toMatchObject({ pill: "TypeScript · not downloaded", mark: "hollow" });
    expect(ids(view)).toEqual(["settings"]);
  });

  test("a Host without language tooling, or a language without a server, is syntax only", () => {
    const local = statusView(input({ file: file({ phase: "local" }), runtimes: [] }));

    expect(local).toMatchObject({ kind: "syntax", mark: "none", pill: "TypeScript" });

    // A connected Windows Host isn't waiting to connect: its tools don't exist yet.
    const windows = statusView(
      input({ file: file({ phase: "local" }), runtimes: [], windowsHost: true })
    );

    expect(windows.why).toBe(
      "Language tools aren't available on Windows hosts yet. Highlighting works."
    );

    const none = statusView(
      input({ language: "Go", file: file({ providers: [], contexts: {} }), runtimes: [] })
    );

    expect(none.why).toBe("Highlighting works. Go has no language server yet.");
  });

  test("an eligible provider not yet acquired is setting up", () => {
    const view = statusView(input({ file: file({ contexts: {} }), runtimes: [] }));

    expect(view.kind).toBe("setting-up");
  });
});

describe("the project's formatter", () => {
  const formatter = (trusted: boolean, ignored = false) =>
    ({ tool: "oxfmt", ignored, trusted }) as const;

  test("untrusted: says the project's formatter waits for Trust, and offers it", () => {
    const view = statusView(
      input({ trust: trust("declined", "bundled"), file: file({ formatter: formatter(false) }) })
    );

    expect(view.why).toEndWith("Formatting uses oxfmt once you trust polaris.");
    expect(view.facts).toContainEqual({
      label: "Formatter",
      value: "oxfmt",
      mono: true,
      note: "needs Trust",
    });
    expect(ids(view).filter((id) => id === "trust")).toEqual(["trust"]);
  });

  test("untrusted with the project's TypeScript bundled still leads with Trust", () => {
    const view = statusView(
      input({
        trust: trust("undecided", "bundled", null),
        file: file({ formatter: formatter(false) }),
      })
    );

    expect(view.why).toEndWith("Formatting uses oxfmt once you trust polaris.");
    expect(ids(view)[0]).toBe("trust");
  });

  test("trusted: the formatter is a fact, nothing to do", () => {
    const view = statusView(
      input({ trust: trust("trusted", "project"), file: file({ formatter: formatter(true) }) })
    );

    expect(view.why).not.toContain("Formatting uses");
    expect(view.facts).toContainEqual({
      label: "Formatter",
      value: "oxfmt",
      mono: true,
      note: "from this project",
    });
    expect(ids(view)).not.toContain("trust");
  });

  test("a file the project's ignore files exclude shows no formatter", () => {
    const view = statusView(
      input({
        trust: trust("declined", "bundled"),
        file: file({ formatter: formatter(false, true) }),
      })
    );

    expect(view.why).not.toContain("Formatting uses");
    expect(view.facts.map((fact) => fact.label)).not.toContain("Formatter");
  });
});

test("the unavailable popover preserves the typed installation failure", () => {
  const view = statusView(
    input({
      file: file({
        phase: "failed",
        failure: {
          reason: "conflict",
          message: "Version updates require an explicit update request",
        },
      }),
      runtimes: [],
    })
  );

  expect(view.why).toContain("changed while this request was running");
  expect(view.stderr).toBe("Version updates require an explicit update request");
  expect(ids(view)).toContain("check-again");
});

test("server failure uses plain typed copy, last log line and recovery actions", () => {
  const view = statusView(
    input({
      file: file({
        phase: "failed",
        failure: { reason: "server-failed", message: "Language operation: server-failed" },
      }),
      runtimes: [],
      lastLogLine: "initializing\nError: Cannot find module tsserver.js\n",
    })
  );

  expect(view.why).toBe(
    "The language server couldn't start or stopped responding. Highlighting works meanwhile."
  );
  expect(view.stderr).toBe("Error: Cannot find module tsserver.js");
  expect(view.providerId).toBe(TS);
  expect(ids(view)).toEqual(["restart", "show-log", "settings"]);

  const silent = statusView(
    input({
      file: file({
        phase: "failed",
        failure: { reason: "server-failed", message: "Language operation: server-failed" },
      }),
      runtimes: [],
    })
  );

  expect(silent.stderr).toBeNull();
});

test("failed launch with no automatic retry offers Restart and the actual last log line", () => {
  const view = statusView(
    input({
      runtimes: [running({ ...runtimes.failed, retryAt: null })],
      lastLogLine: "spawn failed: executable missing",
    })
  );

  expect(view).toMatchObject({
    kind: "stopped",
    mark: "failed",
    stderr: "spawn failed: executable missing",
  });
  expect(ids(view)).toEqual(["restart", "show-log"]);
});
