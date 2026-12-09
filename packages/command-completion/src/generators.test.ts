import { describe, expect, test } from "bun:test";
import { complete } from "./complete.ts";
import type { FigSubcommand } from "./figTypes.ts";
import { createSpecRegistry } from "./registry.ts";
import type { GeneratorRequest, GeneratorResult } from "./types.ts";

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
});
