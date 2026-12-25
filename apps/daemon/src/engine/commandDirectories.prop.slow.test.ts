/** What `commandDirectories` reads in a command, beside where real shells ran it (ADR 0011). */
import { afterAll, beforeAll, expect } from "bun:test";
import { mkdirSync, realpathSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { newTempDir, removeTempDir } from "../platform/tempDir.testing.ts";
import { pbtRuns, pbtTimeout } from "../verification/pbt.ts";
import { commandDirectories } from "./commandDirectories.ts";

const shells =
  process.platform === "win32"
    ? []
    : ["bash", "zsh"].flatMap((name) => {
        const path = Bun.which(name);

        return path === null ? [] : [path];
      });

/** Stands where a check would, and prints the directory it ran in. */
const CHECK = "pwd -P";

let root = "";

let cwd = "";

beforeAll(() => {
  root = realpathSync.native(newTempDir("command-directories-"));
  cwd = join(root, "x", "wt");

  // Every relative step of the generators below exists from most places.
  for (const place of [cwd, join(root, "x"), root])
    for (const path of ["a/b", "a/a", "b/a", "b/b", "my app/a", "my\\app/a"])
      mkdirSync(join(place, path), { recursive: true });
  symlinkSync(join(cwd, "a"), join(cwd, "link"));
  symlinkSync(cwd, join(cwd, "b", "top"));
  writeFileSync(join(cwd, "file"), "");
});

afterAll(() => {
  removeTempDir(root);
});

/** Each directory a check in `script` ran in. */
const ranIn = async (shell: string, script: string) => {
  const rc = shell.endsWith("zsh") ? ["-f"] : ["--norc", "--noprofile"];

  const child = Bun.spawn([shell, ...rc, "-c", `${script}\nwait`], {
    cwd,
    env: { PATH: process.env.PATH ?? "", HOME: root, PWD: cwd },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "ignore",
  });

  const out = await new Response(child.stdout).text();
  await child.exited;

  return new Set(out.split("\n").filter((line) => line.startsWith("/")));
};

const isDirectory = (path: string) =>
  statSync(path, { throwIfNoEntry: false })?.isDirectory() === true;

/** Fails when a check ran somewhere `named` leaves out; a directory that is gone says nothing. */
const covers = async (script: string, named: ReadonlyArray<string>) => {
  if (!named.every(isDirectory)) return;
  const known = new Set(named.map((path) => realpathSync.native(path)));

  for (const shell of shells) {
    const strays = [...(await ranIn(shell, script))].filter((path) => !known.has(path));
    expect(
      strays,
      `${shell} ran ${JSON.stringify(script)} outside ${[...known].join(", ")}`
    ).toEqual([]);
  }
};

const target = gen.constantFrom(
  "a",
  "b",
  "..",
  "../..",
  "'my app'",
  "ROOT/x/wt",
  '"ROOT/x"',
  '"my\\app"',
  "./a"
);

const followed = gen
  .array(
    gen.tuple(
      gen.constantFrom("", "-L ", "-- ", "-L -- "),
      target,
      gen.constantFrom(" && ", "; ", "\n"),
      gen.constantFrom("plain", "subshell", "nested", "piped")
    ),
    { minLength: 1, maxLength: 5 }
  )
  .map((steps) =>
    steps
      .map(([option, to, joint, form]) => {
        const step = `cd ${option}${to}${joint}${CHECK}`;

        if (form === "subshell") return `(${step})\n${CHECK}`;

        if (form === "nested") return `( (${step}); cd b && ${CHECK}); ${CHECK}`;

        return form === "piped" ? `(${step}) | cat` : step;
      })
      .join("\n")
  );

const steps = gen.constantFrom(
  "cd ..",
  "cd ..",
  "cd ..",
  "cd a",
  "cd b",
  "cd ROOT/x/wt",
  "cd ROOT/x",
  "cd link",
  "cd -P link",
  "cd -P b/top",
  "cd -L ..",
  "cd -e a",
  "cd file",
  "cd gone",
  "pushd a",
  "cd a >/dev/null",
  "cd a 2>&1"
);

const checks = gen.constantFrom(
  CHECK,
  CHECK,
  CHECK,
  "true",
  "false",
  "false",
  "[ -d a ]",
  "echo 'cd ..'",
  "# cd ..\ntrue"
);

/** Forms that are mostly unknown, and so end the reading of what they stand in. */
const unread = gen.constantFrom(
  "cd -P ..",
  "cd a/..",
  "cd -",
  "cd",
  "cd a b",
  "popd",
  "cd a <gone",
  "! cd a",
  "eval 'cd ..'",
  "command cd ..",
  "X=1 cd a",
  "true \\\n && cd ..",
  "echo $(cd .. && pwd -P)",
  "f() { cd ..; }; f"
);

const piece = gen
  .tuple(gen.int(0, 19), steps, checks, unread)
  .map(([pick, step, check, other]) => (pick === 0 ? other : pick < 9 ? step : check));

const joint = gen.constantFrom(
  " && ",
  " && ",
  " && ",
  "; ",
  "; ",
  "\n",
  "\n",
  " || ",
  " || ",
  " | ",
  " & ",
  " |& "
);

const wrapped = (text: string, form: string) => {
  const forms = new Map([
    ["subshell", `(${text})`],
    ["group", `{ ${text}\n}`],
    ["then", `if true; then ${text}\nfi`],
    ["else", `if false; then true; else ${text}\nfi`],
    ["condition", `if ${text}\nthen ${CHECK}; fi`],
    ["loop", `for i in 1 2; do ${text}\ndone`],
  ]);

  return forms.get(form) ?? text;
};

const form = gen.constantFrom(
  "plain",
  "plain",
  "plain",
  "plain",
  "plain",
  "subshell",
  "subshell",
  "subshell",
  "group",
  "then",
  "else",
  "condition",
  "loop"
);

const run = gen
  .tuple(gen.array(gen.tuple(piece, joint), { minLength: 1, maxLength: 3 }), form)
  .map(([parts, as]) =>
    wrapped(parts.map(([text, by], at) => (at === 0 ? "" : by) + text).join(""), as)
  );

const mixed = gen
  .tuple(gen.array(gen.tuple(run, joint), { minLength: 1, maxLength: 4 }), form)
  .map(([parts, as]) => wrapped(parts.map(([text, by]) => text + by).join("") + CHECK, as));

const RUNS = pbtRuns(200);

const SETTLED = "settled";

propTest(
  "each form that is followed is, and every check in it ran where it says",
  { maxRuns: RUNS, timeout: pbtTimeout(RUNS, 400) },
  property(followed, async (text) => {
    const script = text.replaceAll("ROOT", root);
    const named = commandDirectories(script, cwd);

    expect(named, script).not.toBeNull();
    await covers(script, named ?? []);
  })
);

propTest(
  "whatever a command mixes, no check in it ran where its directories leave out",
  { maxRuns: RUNS, timeout: pbtTimeout(RUNS, 400) },
  property(mixed, async (text, t) => {
    const script = text.replaceAll("ROOT", root);
    const named = commandDirectories(script, cwd);

    if (named === null) return;
    t.collect(SETTLED);
    await covers(script, named);
  })
    .example([`false && cd a; cd .. && ${CHECK}`])
    .example([`true || cd a && cd .. && ${CHECK}`])
    .example([`cd -P b/top && cd .. && ${CHECK}`])
    .example([`cd -e a; ${CHECK}`])
    .example([`cd a & cd .. && ${CHECK}`])
    .example([`(cd a && true) && cd .. && ${CHECK}`])
    .cover(SETTLED, 10)
);
