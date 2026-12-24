import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { basename, join } from "node:path";
import { beforeEach, expect } from "bun:test";
import { Effect, Layer } from "effect";
import { posixTest } from "../platform/testing.ts";
import { tempDir } from "../platform/tempDir.testing.ts";
import { prepareShellIntegration } from "./shellIntegration.ts";
import { retireStaleIntegration } from "./staleIntegration.ts";
import { Terminals, makeTerminalsWith } from "./Terminals.ts";

const why = "Shell Integration needs a POSIX owner";

let root = "";

beforeEach(() => {
  root = tempDir("polaris-stale-shell-");
});

/** The files the first release wrote, zsh's four startup files among them. */
const FIRST_RELEASE = [
  ".zshenv",
  ".zprofile",
  ".zshrc",
  ".zlogin",
  "zsh-hooks",
  "bash-rc",
  "fish-init",
];

/** A folder as an earlier Daemon left it: its name is the hash of its scripts. */
const oldFolder = (names: ReadonlyArray<string>, extra: Record<string, string> = {}) => {
  const scripts = Object.fromEntries(names.map((name) => [name, `# old ${name}\n`]));
  const hash = createHash("sha256").update(JSON.stringify(scripts)).digest("hex");
  const folder = join(root, `shell-integration-${hash}`);
  mkdirSync(folder, { recursive: true, mode: 0o700 });

  for (const [name, text] of Object.entries({ ...scripts, ...extra }))
    writeFileSync(join(folder, name), text, { mode: 0o600 });

  return folder;
};

const prepared = () => {
  const current = prepareShellIntegration(root);

  if (current === null) throw new Error("no shell integration directory");

  return current;
};

posixTest(why)(
  "an old folder's zsh history is moved out, and the next start removes the folder",
  () => {
    const current = prepared();
    const folder = oldFolder(FIRST_RELEASE, { ".zsh_history": ": 1:0;make deploy\n" });
    mkdirSync(join(folder, ".zsh_sessions"));
    writeFileSync(join(folder, ".zsh_sessions", "a.history"), "ls\n");

    const moved = retireStaleIntegration(current, []);

    const text = (name: string) =>
      readFileSync(
        moved.find((path) => path.includes(name))!,
        "utf8"
      );

    expect(moved).toHaveLength(2);
    expect(text("/zsh_history-")).toBe(": 1:0;make deploy\n");
    expect(readdirSync(moved.find((path) => path.includes("/zsh_sessions-"))!)).toEqual([
      "a.history",
    ]);

    // A shell nobody recorded may write there once more: that file is kept beside the first.
    writeFileSync(join(folder, ".zsh_history"), "later\n");
    const again = retireStaleIntegration(current, []);

    expect(again.map((path) => readFileSync(path, "utf8"))).toEqual(["later\n"]);
    expect(text("/zsh_history-")).toBe(": 1:0;make deploy\n");

    expect(retireStaleIntegration(current, [])).toEqual([]);
    expect(existsSync(folder)).toBe(false);
    expect(existsSync(join(current, ".zshenv"))).toBe(true);
  }
);

posixTest(why)("folders without history go at once, with the leftovers of ended shells", () => {
  const current = prepared();

  const folder = oldFolder([".zshenv", "bash-rc", "fish-init"], {
    ".zcompdump-host-5.9": "cache",
    "nonce-0b0e7a52-0000-4000-8000-000000000000": "secret",
  });

  retireStaleIntegration(current, []);
  expect(existsSync(folder)).toBe(false);
});

posixTest(why)("a folder with a changed, unknown or linked file is left whole", () => {
  const current = prepared();
  const base = [".zshenv", "bash-rc", "fish-init"];
  const changed = oldFolder(base, { ".zshenv": "export MINE=1\n" });
  const unknown = oldFolder(FIRST_RELEASE, { "notes.txt": "mine" });
  const elsewhere = join(root, "elsewhere");
  writeFileSync(elsewhere, "kept\n");
  symlinkSync(elsewhere, join(unknown, ".zsh_history"));

  expect(retireStaleIntegration(current, [])).toEqual([]);
  expect(readFileSync(join(changed, ".zshenv"), "utf8")).toBe("export MINE=1\n");
  expect(readdirSync(unknown)).toHaveLength(FIRST_RELEASE.length + 2);
  expect(readFileSync(elsewhere, "utf8")).toBe("kept\n");
});

/** Starts the terminals service on the temp state directory, as a Daemon start does. */
const startTerminals = () =>
  Effect.runPromise(
    Effect.scoped(
      Effect.void.pipe(
        Effect.provide(Layer.effect(Terminals, makeTerminalsWith({ stateDir: root })))
      )
    )
  );

posixTest(why)(
  "a Daemon start keeps old folders while a recorded shell runs, then clears them",
  async () => {
    const folder = oldFolder(FIRST_RELEASE, { ".zsh_history": "kept\n" });
    const shell = Bun.spawn(["/bin/sleep", "600"]);

    const record = { id: "t", cwd: root, argv: ["zsh"], pid: shell.pid };
    const recordShell = () => writeFileSync(join(root, "terminals.json"), JSON.stringify([record]));

    try {
      recordShell();
      await startTerminals();
      expect(readdirSync(folder)).toHaveLength(FIRST_RELEASE.length + 1);
    } finally {
      shell.kill();
      await shell.exited;
    }

    recordShell();
    await startTerminals();
    const recovered = join(root, "recovered-shell-history");
    expect(readdirSync(recovered)).toEqual([`zsh_history-${basename(folder).slice(18, 30)}`]);
    await startTerminals();
    expect(existsSync(folder)).toBe(false);
  }
);
