import { describe, expect, test } from "bun:test";
import type { ProfileFunction } from "@polaris/protocol";
import { opensInEditor } from "./labels.ts";
import { originOf, originsOf } from "./origin.ts";

const fn = (file: string | null, name = "work"): ProfileFunction => ({
  name,
  file,
  line: file === null ? null : 12,
  selfMs: 1,
  totalMs: 1,
});

const CHECKOUT = "/home/ada/ledger";

describe("originOf", () => {
  test.each([
    ["a checkout-relative file", "src/ledger/overdue.ts", "own"],
    ["a file URL inside the checkout", "file:///home/ada/ledger/src/fx.ts", "own"],
    ["an absolute path inside the checkout", "/home/ada/ledger/src/fx.ts", "own"],
    ["a dependency in the checkout", "node_modules/hono/dist/router.js", "dependency"],
    ["a nested dependency", "packages/api/node_modules/zod/lib/index.mjs", "dependency"],
    [
      "a dependency in a global cache",
      "/home/ada/.bun/install/cache/effect@4/dist/x.js",
      "dependency",
    ],
    ["an absolute path outside the checkout", "/opt/tools/lib/shim.js", "dependency"],
    ["a Windows path outside the checkout", "C:\\tools\\shim.js", "dependency"],
    ["a Node built-in", "node:internal/timers", "runtime"],
    ["a Bun built-in", "bun:sqlite", "runtime"],
    ["a builtin module", "builtin:fs", "runtime"],
    ["a Bun 1.4.4 internal binding", "internal:fs/binding", "runtime"],
    ["a Bun 1.4.4 internal stream", "internal:streams/readable", "runtime"],
    ["a Node wasm frame", "wasm://wasm/0012abcd", "runtime"],
    ["an older Node internal", "internal/process/task_queues.js", "runtime"],
    ["a Node URL for an internal", "node:internal/streams/readable", "runtime"],
    ["a path climbing out of the checkout", "../shared/lib.ts", "dependency"],
    ["a Windows path climbing out of the checkout", "..\\shared\\lib.ts", "dependency"],
    ["a native frame without a file", null, "runtime"],
    ["a frame with an empty file", "", "runtime"],
  ] as const)("%s is %s", (_, file, origin) => {
    expect(originOf(fn(file), CHECKOUT)).toBe(origin);
  });

  test("the Daemon's idle root is idle, while other fileless V8 frames are the runtime's", () => {
    expect(originOf(fn(null, "(idle)"), CHECKOUT)).toBe("idle");
    expect(originOf(fn(null, "(garbage collector)"), CHECKOUT)).toBe("runtime");
    expect(originOf(fn(null, "(program)"), CHECKOUT)).toBe("runtime");
  });

  test("a function named (idle) with a file is code, not idle time", () => {
    expect(originOf(fn("src/idle.ts", "(idle)"), CHECKOUT)).toBe("own");
  });

  test("without a checkout, relative files are still the checkout's own and absolute ones aren't", () => {
    expect(originOf(fn("src/fx.ts"), null)).toBe("own");
    expect(originOf(fn("/home/ada/ledger/src/fx.ts"), null)).toBe("dependency");
  });
});

describe("a Windows checkout", () => {
  const WINDOWS = "C:\\Users\\ada\\ledger";

  test.each([
    ["a backslash path inside it", "C:\\Users\\ada\\ledger\\src\\fx.ts", "own"],
    ["a file URL inside it", "file:///C:/Users/ada/ledger/src/fx.ts", "own"],
    ["a path differing only in case", "c:\\users\\Ada\\Ledger\\src\\fx.ts", "own"],
    ["a file URL with a lower-case drive", "file:///c:/Users/ada/ledger/src/fx.ts", "own"],
    ["a dependency inside it", "C:\\Users\\ada\\ledger\\node_modules\\hono\\x.js", "dependency"],
    ["a sibling checkout", "C:\\Users\\ada\\ledger-old\\src\\fx.ts", "dependency"],
    ["another drive", "D:\\Users\\ada\\ledger\\src\\fx.ts", "dependency"],
  ] as const)("%s is %s", (_, file, origin) => {
    expect(originOf(fn(file), WINDOWS)).toBe(origin);
  });

  test("its own files open in the editor by a checkout-relative path", () => {
    expect(opensInEditor(fn("file:///C:/Users/ada/ledger/src/fx.ts"), WINDOWS)).toBe(true);
    expect(opensInEditor(fn("D:\\elsewhere\\fx.ts"), WINDOWS)).toBe(false);
  });
});

test("a path climbing out of the checkout doesn't open in the editor", () => {
  expect(opensInEditor(fn("../shared/lib.ts"), CHECKOUT)).toBe(false);
  expect(opensInEditor(fn("..\\shared\\lib.ts"), CHECKOUT)).toBe(false);
  expect(opensInEditor(fn("src/../lib.ts"), CHECKOUT)).toBe(true);
});

describe("originsOf", () => {
  test("follows the checkout it is asked with", () => {
    const functions = [fn("/home/ada/ledger/src/fx.ts"), fn("node:fs")];

    expect(originsOf(functions, CHECKOUT)).toEqual(["own", "runtime"]);
    expect(originsOf(functions, "/home/ada/other")).toEqual(["dependency", "runtime"]);
  });
});
