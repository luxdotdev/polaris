import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { complete } from "./complete.ts";
import type { FigSubcommand } from "./figTypes.ts";
import { createGuardedRunGenerator } from "./generators.ts";
import { createSpecRegistry } from "./registry.ts";
import type { GeneratorRequest, GeneratorResult, QuoteKind } from "./types.ts";

const okResult = (stdout: string): GeneratorResult => ({
  stdout,
  exitCode: 0,
  truncated: false,
  cached: false,
});

describe("generators and templates", () => {
  test("wires vendored git checkout branch generator through runGenerator and postProcess", async () => {
    const requests: Array<GeneratorRequest> = [];

    const suggestions = await complete("git checkout feat", 17, {
      cwd: "/workspace/app",
      terminalId: "term-42",
      runGenerator: async (request) => {
        requests.push(request);
        const cmd = Array.isArray(request.script) ? request.script.join(" ") : request.script;

        if (cmd.includes("branch")) {
          return okResult("* main\n  feat/command-completion\n  fix/typo\n");
        }

        return okResult("");
      },
    });

    expect(requests.length).toBeGreaterThan(0);
    expect(requests.every((req) => req.cwd.replace(/\/$/, "") === "/workspace/app")).toBe(true);
    expect(requests.every((req) => req.terminalId === "term-42")).toBe(true);
    expect(suggestions.map((s) => s.name)).toContain("feat/command-completion");
  });

  test("wires vendored npm run script generator through runGenerator", async () => {
    const requests: Array<GeneratorRequest> = [];

    const suggestions = await complete("npm run b", 9, {
      cwd: "/workspace/app",
      runGenerator: async (request) => {
        requests.push(request);

        return okResult(
          JSON.stringify({
            scripts: {
              build: "tsc -b",
              bench: "bun run bench",
              dev: "vite",
            },
          })
        );
      },
    });

    expect(requests.length).toBeGreaterThan(0);
    expect(suggestions.map((s) => s.name)).toEqual(["bench", "build"]);
  });

  test("runs cd folders generator and ls filepaths template through runGenerator", async () => {
    const cdRequests: Array<GeneratorRequest> = [];

    const cdResults = await complete("cd src/co", 9, {
      cwd: "/workspace",
      runGenerator: async (request) => {
        cdRequests.push(request);

        return okResult("components/\nconfig/\nindex.ts\n.DS_Store\n");
      },
    });

    expect(cdRequests).toHaveLength(1);
    expect(cdRequests[0]?.script).toEqual(["ls", "-1ApL"]);
    expect(cdRequests[0]?.cwd).toBe("/workspace/src/");
    expect(cdResults.map((s) => s.name)).toEqual(["config/", "components/"]);
    expect(cdResults[0]?.replaceStart).toBe(7);
    expect(cdResults[0]?.replaceEnd).toBe(9);

    const lsRequests: Array<GeneratorRequest> = [];

    const lsResults = await complete("ls ", 3, {
      cwd: "/workspace",
      runGenerator: async (request) => {
        lsRequests.push(request);

        return okResult("README.md\nsrc/\n.gitignore\n.DS_Store\n");
      },
    });

    const lsPaths = lsResults.filter((s) => s.kind === "file" || s.kind === "folder");

    expect(lsRequests).toHaveLength(1);
    expect(lsRequests[0]?.script).toEqual(["ls", "-1ApL"]);
    expect(lsPaths.map((s) => s.name)).toEqual(["README.md", "src/", ".gitignore", "../"]);
    expect(lsPaths.find((s) => s.name === "src/")?.kind).toBe("folder");
    expect(lsPaths.find((s) => s.name === "README.md")?.kind).toBe("file");
  });

  test("forwards timeoutMs, cacheKey, splitOn, getQueryTerm and custom executeCommand", async () => {
    const requests: Array<GeneratorRequest> = [];

    const spec: FigSubcommand = {
      name: "ctl",
      subcommands: [
        {
          name: "get",
          args: {
            generators: [
              {
                script: (tokens) => ["ctl-list", tokens[1] ?? ""],
                scriptTimeout: 1200,
                cache: { cacheKey: "ctl:items", strategy: "max-age", ttl: 5000 },
                splitOn: "\n",
                getQueryTerm: ":",
              },
              {
                custom: async (tokens, executeCommand) => {
                  const res = await executeCommand({
                    command: "ctl-meta",
                    args: [tokens[0] ?? ""],
                    timeout: 800,
                  });

                  return [{ name: res.stdout.trim(), description: "from custom" }];
                },
              },
            ],
          },
        },
      ],
    };

    const registry = createSpecRegistry({});
    registry.register("ctl", spec);

    const suggestions = await complete("ctl get ns:pod", 14, {
      cwd: "/repo",
      terminalId: "term-7",
      registry,
      runGenerator: async (request) => {
        requests.push(request);

        if (Array.isArray(request.script) && request.script[0] === "ctl-list") {
          return okResult("pod-alpha\npod-beta\nservice-a\n");
        }

        return okResult("ns:pod-custom\n");
      },
    });

    const listReq = requests.find(
      (req) => Array.isArray(req.script) && req.script[0] === "ctl-list"
    );

    const customReq = requests.find(
      (req) => Array.isArray(req.script) && req.script[0] === "ctl-meta"
    );

    expect(listReq).toEqual({
      terminalId: "term-7",
      cwd: "/repo",
      script: ["ctl-list", "get"],
      timeoutMs: 1200,
      cacheKey: "ctl:items",
    });

    expect(customReq).toEqual({
      terminalId: "term-7",
      cwd: "/repo",
      script: ["ctl-meta", "ctl"],
      timeoutMs: 800,
    });

    const alpha = suggestions.find((s) => s.name === "pod-alpha");

    expect(alpha?.replaceStart).toBe(11);
    expect(alpha?.replaceEnd).toBe(14);
    expect(suggestions.map((s) => s.name)).toContain("ns:pod-custom");
  });

  test("degrades gracefully when runGenerator throws or signal is aborted", async () => {
    const spec: FigSubcommand = {
      name: "flaky",
      args: {
        suggestions: ["static-choice"],
        generators: {
          script: ["boom"],
          postProcess: (out) => [{ name: out }],
        },
      },
    };

    const registry = createSpecRegistry({});
    registry.register("flaky", spec);

    const fallback = await complete("flaky st", 8, {
      cwd: "/repo",
      registry,
      runGenerator: async () => {
        throw new Error("Host offline");
      },
    });

    expect(fallback.map((s) => s.name)).toEqual(["static-choice"]);

    const controller = new AbortController();
    controller.abort();

    const aborted = await complete("flaky st", 8, {
      cwd: "/repo",
      registry,
      signal: controller.signal,
    });

    expect(aborted).toEqual([]);
  });

  test("quotes/escapes path insertions and computes raw offsets for quoted and escaped paths", async () => {
    const apply = (
      line: string,
      item: { replaceStart: number; replaceEnd: number; insertValue: string }
    ) => `${line.slice(0, item.replaceStart)}${item.insertValue}${line.slice(item.replaceEnd)}`;

    const unquotedLine = "cd My";

    const unquoted = await complete(unquotedLine, unquotedLine.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("My Docs/\nOther/\n"),
    });

    const myDocs = unquoted.find((s) => s.name === "My Docs/");

    expect(myDocs).toBeDefined();
    expect(apply(unquotedLine, myDocs!)).toBe("cd My\\ Docs/");

    const doubleQuotedSlash = 'cd "foo bar/ne';

    const dqResults = await complete(doubleQuotedSlash, doubleQuotedSlash.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("next/\nnew dir/\n"),
    });

    const nextDir = dqResults.find((s) => s.name === "next/");
    const newDir = dqResults.find((s) => s.name === "new dir/");

    expect(apply(doubleQuotedSlash, nextDir!)).toBe('cd "foo bar/next/');
    expect(apply(doubleQuotedSlash, newDir!)).toBe('cd "foo bar/new dir/');

    const midClosedQuote = 'cd "foo bar/next"';

    const midResults = await complete(midClosedQuote, 14, {
      cwd: "/workspace",
      runGenerator: async () => okResult("next/\n"),
    });

    expect(
      apply(
        midClosedQuote,
        midResults.find((s) => s.name === "next/")!
      )
    ).toBe('cd "foo bar/next/"');

    const openDoubleQuote = 'cd "My';

    const openDqResults = await complete(openDoubleQuote, openDoubleQuote.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("My Docs/\n"),
    });

    expect(
      apply(
        openDoubleQuote,
        openDqResults.find((s) => s.name === "My Docs/")!
      )
    ).toBe('cd "My Docs/');

    const singleQuoted = "cd 'foo bar/it";

    const sqResults = await complete(singleQuoted, singleQuoted.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("it's dir/\n"),
    });

    expect(
      apply(
        singleQuoted,
        sqResults.find((s) => s.name === "it's dir/")!
      )
    ).toBe("cd 'foo bar/it'\\''s dir/");

    const escapedSlash = "cd foo\\ bar/ne";

    const escResults = await complete(escapedSlash, escapedSlash.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("new dir/\n"),
    });

    expect(
      apply(
        escapedSlash,
        escResults.find((s) => s.name === "new dir/")!
      )
    ).toBe("cd foo\\ bar/new\\ dir/");

    // Also verify filepath template (`ls`) raw offsets and quoting.
    const lsQuoted = 'ls "foo bar/ne';

    const lsQuotedResults = await complete(lsQuoted, lsQuoted.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("next file.txt\n"),
    });

    expect(
      apply(
        lsQuoted,
        lsQuotedResults.find((s) => s.name === "next file.txt")!
      )
    ).toBe('ls "foo bar/next file.txt');

    const lsUnquoted = "ls My";

    const lsUnquotedResults = await complete(lsUnquoted, lsUnquoted.length, {
      cwd: "/workspace",
      runGenerator: async () => okResult("My File (1).txt\n"),
    });

    expect(
      apply(
        lsUnquoted,
        lsUnquotedResults.find((s) => s.name === "My File (1).txt")!
      )
    ).toBe("ls My\\ File\\ \\(1\\).txt");
  });

  test("bounds concurrent generators to the Daemon per-Terminal cap and retries transient 'too many' errors", async () => {
    let inFlight = 0;
    let maxInFlight = 0;
    let rejectedByCap = 0;
    let waveReleased = false;
    const held: Array<() => void> = [];

    const results = await complete("git checkout ", 13, {
      cwd: "/workspace",
      terminalId: "term-cap",
      runGenerator: async (request) => {
        inFlight += 1;
        maxInFlight = Math.max(maxInFlight, inFlight);

        if (inFlight > 2) {
          rejectedByCap += 1;
          inFlight -= 1;
          throw new Error("Too many generators are running");
        }

        // Hold the initial wave across a microtask so any 3rd unblocked generator would overlap too.
        if (!waveReleased) {
          const release = new Promise<void>((resolve) => {
            held.push(resolve);
          });

          if (held.length === 2) {
            queueMicrotask(() => {
              waveReleased = true;

              while (held.length > 0) held.shift()?.();
            });
          }

          await release;
        }

        inFlight -= 1;

        const cmd = Array.isArray(request.script) ? request.script.join(" ") : request.script;

        if (cmd.includes("branch")) return okResult("* main\n  feat/bounded\n");

        if (cmd.includes("tag")) return okResult("v1.0.0\n");

        return okResult("README.md\nsrc/\n");
      },
    });

    expect(maxInFlight).toBe(2);
    expect(rejectedByCap).toBe(0);

    const names = results.map((s) => s.name);

    expect(names).toContain("feat/bounded");
    expect(names).toContain("v1.0.0");
    expect(names).toContain("README.md");

    // Transient 'too many' rejections from external load are retried until they succeed.
    let attempts = 0;
    const delays: Array<number> = [];

    const guarded = createGuardedRunGenerator(
      async () => {
        attempts += 1;

        if (attempts <= 2) throw new Error("Too many generators are running");

        return okResult("recovered-item\n");
      },
      undefined,
      undefined,
      async (ms) => {
        delays.push(ms);

        return true;
      }
    );

    const retrySpec: FigSubcommand = {
      name: "busy",
      args: {
        generators: {
          script: ["list-items"],
        },
      },
    };

    const registry = createSpecRegistry({});
    registry.register("busy", retrySpec);

    const retried = await complete("busy ", 5, {
      cwd: "/workspace",
      registry,
      runGenerator: guarded,
    });

    expect(attempts).toBe(3);
    expect(delays).toEqual([25, 50]);
    expect(retried.map((s) => s.name)).toEqual(["recovered-item"]);
  });

  test("escapes Host-generated suggestions in every quote context and round-trips through real shells", async () => {
    const ACCEPT_UNSAFE_RE = /[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u;

    const apply = (
      line: string,
      item: { replaceStart: number; replaceEnd: number; insertValue: string }
    ) => `${line.slice(0, item.replaceStart)}${item.insertValue}${line.slice(item.replaceEnd)}`;

    const scratch = mkdtempSync(join(tmpdir(), "polaris-v168-"));
    const marker = join(scratch, "pwned");

    try {
      const payloads = [
        "fix;id",
        `a$(touch ${marker})`,
        "x`backtick`y",
        "it's",
        "sp ace",
        "back\\slash",
        "trailing\\",
        'say"hi"',
        "bang!1",
        "=ls",
      ];

      const spec: FigSubcommand = {
        name: "ref",
        args: {
          generators: [
            {
              script: ["list-refs"],
              postProcess: () => payloads.map((name) => ({ name })),
            },
            {
              custom: async () => [{ name: "custom;id", type: "arg" }],
            },
          ],
        },
      };

      const registry = createSpecRegistry({});
      registry.register("ref", spec);

      const quoteCases: ReadonlyArray<{
        readonly label: string;
        readonly line: string;
        readonly cursor: number;
        readonly close: string;
        readonly quote: QuoteKind;
      }> = [
        { label: "unquoted", line: "ref ", cursor: 4, close: "", quote: null },
        { label: "single open", line: "ref '", cursor: 5, close: "'", quote: "'" },
        { label: "single mid", line: "ref ''", cursor: 5, close: "", quote: "'" },
        { label: "double open", line: 'ref "', cursor: 5, close: '"', quote: '"' },
        { label: "double mid", line: 'ref ""', cursor: 5, close: "", quote: '"' },
      ];

      const shells = [
        Bun.which("zsh"),
        Bun.which("bash"),
        process.platform === "darwin" ? "/bin/bash" : null,
      ].filter((path, idx, arr): path is string => path !== null && arr.indexOf(path) === idx);

      // Every shell on this machine; Linux CI images may lack zsh.
      expect(shells.length).toBeGreaterThanOrEqual(1);

      const roundTrips: Array<{ readonly argExpr: string; readonly expected: string }> = [];

      for (const qc of quoteCases) {
        const results = await complete(qc.line, qc.cursor, {
          cwd: "/workspace",
          registry,
          runGenerator: async () => okResult("ignored"),
        });

        for (const payload of [...payloads, "custom;id"]) {
          const item = results.find((s) => s.name === payload);

          expect(item).toBeDefined();
          expect(ACCEPT_UNSAFE_RE.test(item!.insertValue)).toBe(false);

          const fullLine = `${apply(qc.line, item!)}${qc.close}`;

          roundTrips.push({ argExpr: fullLine.slice("ref ".length), expected: payload });
        }
      }

      // Vendored git checkout branches (no spaces per git-check-ref-format) are escaped too.
      const gitLine = "git checkout fix";
      const gitBranches = ["fix;id", `fix-$(touch\${IFS}${marker})`, "fix-`id`"];

      const gitResults = await complete(gitLine, gitLine.length, {
        cwd: "/workspace",
        runGenerator: async (request) => {
          const cmd = Array.isArray(request.script) ? request.script.join(" ") : request.script;

          if (cmd.includes("branch")) {
            return okResult(`* main\n${gitBranches.map((b) => `  ${b}`).join("\n")}\n`);
          }

          return okResult("");
        },
      });

      for (const branch of gitBranches) {
        const match = gitResults.find((s) => s.name === branch);

        expect(match).toBeDefined();
        roundTrips.push({
          argExpr: apply(gitLine, match!).slice("git checkout ".length),
          expected: branch,
        });
      }

      const script = roundTrips.map(({ argExpr }) => `printf '%s\\0' ${argExpr}`).join("\n");
      const expectedOutputs = roundTrips.map(({ expected }) => expected);

      const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" };

      for (const shellPath of shells) {
        const argv = shellPath.endsWith("zsh")
          ? [shellPath, "-f", "-c", script]
          : [shellPath, "--norc", "--noprofile", "-c", script];

        const proc = Bun.spawnSync(argv, { env });

        expect(proc.exitCode).toBe(0);
        expect(existsSync(marker)).toBe(false);

        const raw = proc.stdout.toString();

        expect(raw.endsWith("\0")).toBe(true);
        expect(raw.slice(0, -1).split("\0")).toEqual(expectedOutputs);
      }
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  test("preserves literal insertValue on static spec suggestions and help templates", async () => {
    const spec: FigSubcommand = {
      name: "tool",
      options: [{ name: "-am", insertValue: "-am '{cursor}'" }],
      subcommands: [
        { name: "deploy", description: "deploy app" },
        {
          name: "help",
          args: { template: "help" },
        },
      ],
      args: {
        suggestions: [
          "$USER",
          { name: "human-readable", insertValue: "'' " },
          { name: "pattern", insertValue: "color.{cursor}" },
        ],
      },
    };

    const registry = createSpecRegistry({});
    registry.register("tool", spec);

    const staticArg = await complete("tool ", 5, { cwd: "/workspace", registry });

    expect(staticArg.find((s) => s.name === "$USER")?.insertValue).toBe("$USER");
    expect(staticArg.find((s) => s.name === "human-readable")?.insertValue).toBe("'' ");
    expect(staticArg.find((s) => s.name === "pattern")?.insertValue).toBe("color.{cursor}");

    const staticOpt = await complete("tool -am", 8, { cwd: "/workspace", registry });

    expect(staticOpt.find((s) => s.name === "-am")?.insertValue).toBe("-am '{cursor}'");

    const helpResults = await complete("tool help ", 10, { cwd: "/workspace", registry });

    expect(helpResults.find((s) => s.name === "deploy")?.insertValue).toBe("deploy");
  });

  test("drops generator candidates containing control characters or Unicode line separators", async () => {
    const unsafePayloads = [
      "new\nline",
      "tab\there",
      "cr\rhere",
      "esc\u001bseq",
      "del\u007fchar",
      "c1\u0085nel",
      "line\u2028sep",
      "para\u2029sep",
    ];

    const spec: FigSubcommand = {
      name: "ctrl",
      args: {
        template: "filepaths",
        generators: [
          {
            script: ["list-refs"],
            postProcess: () => [
              ...unsafePayloads.map((name) => ({ name })),
              { name: "safe-name", insertValue: "bad\ninsert" },
              { name: "bad\nname", insertValue: "safe-insert" },
              { name: "good-ref" },
            ],
          },
          {
            custom: async () => [{ name: "custom\ttab" }, { name: "good-custom" }],
          },
        ],
      },
    };

    const registry = createSpecRegistry({});
    registry.register("ctrl", spec);

    for (const [line, cursor] of [
      ["ctrl ", 5],
      ["ctrl '", 6],
      ['ctrl "', 6],
    ] as const) {
      const results = await complete(line, cursor, {
        cwd: "/workspace",
        registry,
        runGenerator: async (request) => {
          if (Array.isArray(request.script) && request.script[0] === "ls") {
            return okResult("good.txt\nbad\tfile.txt\n");
          }

          return okResult("ignored");
        },
      });

      const names = results.map((s) => s.name);

      for (const bad of [
        ...unsafePayloads,
        "safe-name",
        "bad\nname",
        "custom\ttab",
        "bad\tfile.txt",
      ]) {
        expect(names).not.toContain(bad);
      }

      expect(names).toContain("good-ref");
      expect(names).toContain("good-custom");
      expect(names).toContain("good.txt");
    }
  });

  test("escapes generator values in separator options and getQueryTerm slices", async () => {
    const apply = (
      line: string,
      item: { replaceStart: number; replaceEnd: number; insertValue: string }
    ) => `${line.slice(0, item.replaceStart)}${item.insertValue}${line.slice(item.replaceEnd)}`;

    const spec: FigSubcommand = {
      name: "ctl",
      options: [
        {
          name: "--ref",
          requiresEquals: true,
          args: {
            generators: {
              script: ["list-refs"],
              postProcess: () => [{ name: "a$(id)" }, { name: "it's" }],
            },
          },
        },
      ],
      args: {
        generators: {
          script: ["list-items"],
          getQueryTerm: ":",
          postProcess: () => [{ name: "pod$(id)" }, { name: "new\nline" }],
        },
      },
    };

    const registry = createSpecRegistry({});
    registry.register("ctl", spec);

    const optDq = 'ctl --ref="a';

    const optDqRes = await complete(optDq, optDq.length, {
      cwd: "/workspace",
      registry,
      runGenerator: async () => okResult(""),
    });

    expect(
      apply(
        optDq,
        optDqRes.find((s) => s.name === "a$(id)")!
      )
    ).toBe('ctl --ref="a\\$(id)');

    const optSq = "ctl --ref='it";

    const optSqRes = await complete(optSq, optSq.length, {
      cwd: "/workspace",
      registry,
      runGenerator: async () => okResult(""),
    });

    expect(
      apply(
        optSq,
        optSqRes.find((s) => s.name === "it's")!
      )
    ).toBe("ctl --ref='it'\\''s");

    const termDq = 'ctl "ns:pod';

    const termDqRes = await complete(termDq, termDq.length, {
      cwd: "/workspace",
      registry,
      runGenerator: async () => okResult(""),
    });

    expect(
      apply(
        termDq,
        termDqRes.find((s) => s.name === "pod$(id)")!
      )
    ).toBe('ctl "ns:pod\\$(id)');

    const termCtrl = "ctl ns:new";

    const termCtrlRes = await complete(termCtrl, termCtrl.length, {
      cwd: "/workspace",
      registry,
      runGenerator: async () => okResult(""),
    });

    expect(termCtrlRes.find((s) => s.name === "new\nline")).toBeUndefined();
  });
});
