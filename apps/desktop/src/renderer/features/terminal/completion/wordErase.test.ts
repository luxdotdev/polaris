import { preloadSpec } from "@polaris/command-completion";
import { beforeAll, expect, test } from "bun:test";
import { harness } from "./authorship.testing.ts";

beforeAll(async () => {
  await preloadSpec("git");
});

const P = "git checkout ma";

// Bash's Alt+Backspace, fish's Ctrl+W and zsh with a short WORDCHARS keep part of these.
const KEPT = ["foo/bar", "./x", "a_b", "  foo"];

const ERASERS = [
  ["Ctrl+W", "\x17"],
  ["Alt+Backspace", "\x1b\x7f"],
] as const;

const erased = ERASERS.flatMap(([name, erase]) =>
  KEPT.map((typed) => [name, typed, erase] as const)
);

test.each(erased)(
  "V-185: output blanking a line after %s on `%s` gives typing no credit",
  async (_name, typed, erase) => {
    const h = harness();

    h.prompt();
    h.type(typed, typed);
    h.type(erase, "");
    h.type(P, P);
    await h.settle();

    expect(h.generated).toEqual([]);
  }
);

test.each(erased)(
  "V-185: nor when the next key echoes before the blank after %s on `%s` is read",
  async (_name, typed, erase) => {
    const h = harness();

    h.prompt();
    h.type(typed, typed);
    h.keys([erase, "g"]);
    h.show("g");
    h.type(P.slice(1), P);
    await h.settle();

    expect(h.generated).toEqual([]);
  }
);

test.each(ERASERS)(
  "V-185: %s on `foo/bar` still restarts the line when the shell reports it empty",
  async (_name, erase) => {
    const h = harness();

    h.prompt();
    h.type("foo/bar", "foo/bar");
    h.keys([erase]);
    h.show("", 0, true);
    h.type(P, P);
    await h.settle();

    expect(h.names()).toContain("main");
  }
);

// Checked in bash 3.2 and 5.3 and in zsh 5.9 with its own and an empty WORDCHARS.
test.each(["foo", "foo ", "foo/", "é"])(
  "Ctrl+W and Alt+Backspace on `%s`, which every shell erases whole, restart the line",
  async (typed) => {
    for (const [, erase] of ERASERS) {
      const h = harness();

      h.prompt();
      h.type(typed, typed);
      h.type(erase, "");
      h.type(P, P);
      await h.settle();

      expect(h.names()).toContain("main");
    }
  }
);
