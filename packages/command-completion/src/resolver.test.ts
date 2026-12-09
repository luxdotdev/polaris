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
});
