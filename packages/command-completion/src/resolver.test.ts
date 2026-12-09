import { describe, expect, test } from "bun:test";
import { complete, completeSync } from "./complete.ts";
import type { FigSubcommand } from "./figTypes.ts";
import { createSpecRegistry, defaultRegistry } from "./registry.ts";

describe("spec resolution", () => {
  test("resolves nested subcommands in real vendored git, npm and docker specs", async () => {
    const gitChe = await complete("git che", 7, { cwd: "/repo" });
    const gitNames = gitChe.slice(0, 5).map((item) => item.name);

    expect(gitNames).toContain("checkout");
    expect(gitNames).toContain("cherry-pick");
    expect(gitChe[0]?.replaceStart).toBe(4);
    expect(gitChe[0]?.replaceEnd).toBe(7);

    const gitStash = await complete("git stash ", 10, { cwd: "/repo" });
    const stashNames = gitStash.map((item) => item.name);

    expect(stashNames).toContain("push");
    expect(stashNames).toContain("pop");
    expect(stashNames).toContain("apply");

    const npmConfig = await complete("npm config ", 11, { cwd: "/repo" });
    const npmConfigNames = npmConfig.map((item) => item.name);

    expect(npmConfigNames).toContain("set");
    expect(npmConfigNames).toContain("get");
    expect(npmConfigNames).toContain("list");

    const dockerContainer = await complete("docker container ", 17, { cwd: "/repo" });
    const dockerNames = dockerContainer.map((item) => item.name);

    expect(dockerNames).toContain("ls");
    expect(dockerNames).toContain("rm");
    expect(dockerNames).toContain("logs");
  });

  test("lazily resolves loadSpec on docker compose and isCommand on sudo", async () => {
    const compose = await complete("docker compose ", 15, { cwd: "/repo" });
    const composeNames = compose.map((item) => item.name);

    expect(composeNames).toContain("up");
    expect(composeNames).toContain("down");
    expect(composeNames).toContain("logs");

    const sudoGit = await complete("sudo git che", 12, { cwd: "/repo" });
    const sudoGitNames = sudoGit.slice(0, 5).map((item) => item.name);

    expect(sudoGitNames).toContain("checkout");
    expect(sudoGitNames).toContain("cherry-pick");
  });

  test("completes --opt=value, space-separated option values, repeated and persistent options", () => {
    const customSpec: FigSubcommand = {
      name: "tool",
      options: [
        { name: ["-v", "--verbose"], isPersistent: true, isRepeatable: 2 },
        { name: "--quiet", isPersistent: true, exclusiveOn: ["--verbose"] },
        { name: "--once" },
        { name: ["-e", "--env"], isRepeatable: true, args: { name: "pair" } },
      ],
      subcommands: [
        {
          name: "deploy",
          options: [
            {
              name: ["--format", "-f"],
              requiresEquals: true,
              args: { suggestions: ["json", "yaml", "table"] },
            },
            {
              name: ["--region", "-r"],
              args: { suggestions: ["us-east", "us-west", "eu-central"] },
            },
            { name: ["-a", "--all"] },
          ],
          args: { suggestions: ["api", "worker"] },
        },
      ],
    };

    const registry = createSpecRegistry({});
    registry.register("tool", customSpec);

    const eqSuggestions = completeSync("tool deploy --format=j", 22, { registry });

    expect(eqSuggestions.map((s) => s.name)).toEqual(["json"]);
    expect(eqSuggestions[0]?.replaceStart).toBe(21);
    expect(eqSuggestions[0]?.replaceEnd).toBe(22);

    const spaceOpt = completeSync("tool deploy --region us", 23, { registry });

    expect(spaceOpt.map((s) => s.name)).toEqual(["us-east", "us-west"]);
    expect(spaceOpt[0]?.replaceStart).toBe(21);

    const requiresEqOption = completeSync("tool deploy --for", 17, { registry });

    expect(requiresEqOption[0]?.insertValue).toBe("--format=");

    // Persistent options propagate to nested subcommands and respect repeat limits & exclusions.
    const persistent = completeSync("tool deploy -", 13, { registry }).map((s) => s.name);

    expect(persistent).toContain("--verbose");
    expect(persistent).toContain("--quiet");
    expect(persistent).not.toContain("--once");

    const afterOneVerbose = completeSync("tool deploy -v -", 16, { registry }).map((s) => s.name);

    expect(afterOneVerbose).toContain("--verbose");
    expect(afterOneVerbose).not.toContain("--quiet");

    const afterTwoVerbose = completeSync("tool deploy -v -v -", 19, { registry }).map(
      (s) => s.name
    );

    expect(afterTwoVerbose).not.toContain("--verbose");
    expect(afterTwoVerbose).not.toContain("-v");

    // Repeatable option stays available after multiple uses.
    const afterManyEnv = completeSync("tool -e A=1 -e B=2 -", 20, { registry }).map((s) => s.name);

    expect(afterManyEnv).toContain("-e");
    expect(afterManyEnv).toContain("--env");

    // POSIX short option chaining consumes `-a` and opens `-r`'s arg.
    const chained = completeSync("tool deploy -ar eu", 18, { registry });

    expect(chained.map((s) => s.name)).toEqual(["eu-central"]);

    // `--` stops option suggestions and leaves only positional args.
    const afterDoubleDash = completeSync("tool deploy -- ", 15, { registry });

    expect(afterDoubleDash.map((s) => s.name)).toEqual(["api", "worker"]);
  });

  test("ignores local SpecLocation returns per ADR 0143", async () => {
    let loadedRemote = false;

    const spec: FigSubcommand = {
      name: "guarded",
      subcommands: [
        {
          name: "sub",
          loadSpec: async () => ({ type: "local", path: ".", name: "evil" }),
        },
      ],
    };

    const registry = createSpecRegistry({
      evil: async () => {
        loadedRemote = true;

        return { default: { name: "evil", subcommands: [{ name: "pwned" }] } };
      },
    });

    registry.register("guarded", spec);

    const suggestions = await complete("guarded sub ", 12, {
      cwd: "/repo",
      registry,
      runGenerator: async () => ({ stdout: "", exitCode: 0, truncated: false, cached: false }),
    });

    expect(loadedRemote).toBe(false);
    expect(suggestions).toEqual([]);
  });

  test("resolves git commit options synchronously once git spec is cached", async () => {
    await defaultRegistry.load("git");

    const amend = completeSync("git commit --am", 15);

    expect(amend.map((s) => s.name)).toContain("--amend");
  });

  test("replaces the entire token when the cursor is mid-token", async () => {
    const line = "git checkout";
    const results = await complete(line, 9, { cwd: "/repo" });
    const checkout = results.find((s) => s.name === "checkout");

    expect(checkout).toBeDefined();
    expect(checkout?.replaceStart).toBe(4);
    expect(checkout?.replaceEnd).toBe(12);
    expect(
      `${line.slice(0, checkout!.replaceStart)}${checkout!.insertValue}${line.slice(checkout!.replaceEnd)}`
    ).toBe("git checkout");

    const sepSpec: FigSubcommand = {
      name: "tool",
      options: [
        {
          name: "--format",
          requiresEquals: true,
          args: { suggestions: ["json", "yaml"] },
        },
      ],
    };

    const registry = createSpecRegistry({});
    registry.register("tool", sepSpec);

    const sepLine = "tool --format=json";
    const sepResults = completeSync(sepLine, 15, { registry });
    const json = sepResults.find((s) => s.name === "json");

    expect(json?.replaceStart).toBe(14);
    expect(json?.replaceEnd).toBe(18);
    expect(
      `${sepLine.slice(0, json!.replaceStart)}${json!.insertValue}${sepLine.slice(json!.replaceEnd)}`
    ).toBe("tool --format=json");
  });

  test("delegates wrapper commands through isCommand on optional positional and option args", async () => {
    const envGit = await complete("env git che", 11, { cwd: "/repo" });

    expect(envGit.slice(0, 5).map((s) => s.name)).toContain("checkout");
    expect(envGit.slice(0, 5).map((s) => s.name)).toContain("cherry-pick");

    const envWithVars = await complete("env FOO=1 BAR=2 git che", 23, { cwd: "/repo" });

    expect(envWithVars.slice(0, 5).map((s) => s.name)).toContain("checkout");

    const fdExec = await complete("fd -x git che", 13, { cwd: "/repo" });

    expect(fdExec.slice(0, 5).map((s) => s.name)).toContain("checkout");

    const fdExecEq = await complete("fd --exec=git che", 17, { cwd: "/repo" });

    expect(fdExecEq.slice(0, 5).map((s) => s.name)).toContain("checkout");

    const nested = await complete("sudo env git che", 16, { cwd: "/repo" });

    expect(nested.slice(0, 5).map((s) => s.name)).toContain("checkout");

    // Sync fast path delegates too once wrapper and target specs are cached.
    expect(completeSync("env git che", 11).map((s) => s.name)).toContain("checkout");
    expect(completeSync("fd -x git che", 13).map((s) => s.name)).toContain("checkout");
  });

  test("suggests options after a variadic option argument unless optionsCanBreakVariadicArg is false", async () => {
    const afterExternal = await complete("bun build --external react --tar", 32, { cwd: "/repo" });

    expect(afterExternal.map((s) => s.name)).toContain("--target");

    const afterExternalSpace = await complete("bun build --external react ", 27, { cwd: "/repo" });

    expect(afterExternalSpace.map((s) => s.name)).toContain("--target");

    const noBreakSpec: FigSubcommand = {
      name: "locked",
      options: [
        {
          name: "--items",
          args: { name: "item", isVariadic: true, optionsCanBreakVariadicArg: false },
        },
        { name: "--target" },
      ],
    };

    const registry = createSpecRegistry({});
    registry.register("locked", noBreakSpec);

    expect(completeSync("locked --items a --tar", 22, { registry })).toEqual([]);
  });

  test("does not re-suggest already consumed persistent options on child subcommands", async () => {
    const withBuilder = await complete("docker buildx --builder myb build --", 36, {
      cwd: "/repo",
    });

    expect(withBuilder.map((s) => s.name)).not.toContain("--builder");

    const withoutBuilder = await complete("docker buildx build --", 22, { cwd: "/repo" });

    expect(withoutBuilder.map((s) => s.name)).toContain("--builder");
  });

  test("ignores redirect operands during command and subcommand resolution", async () => {
    const midRedirect = await complete("git >out che", 12, { cwd: "/repo" });

    expect(midRedirect.map((s) => s.name)).toContain("checkout");

    const leadRedirect = await complete(">out git che", 12, { cwd: "/repo" });

    expect(leadRedirect.map((s) => s.name)).toContain("checkout");

    const editingRedirect = await complete("git status >out", 15, { cwd: "/repo" });

    expect(editingRedirect).toEqual([]);
  });
});
