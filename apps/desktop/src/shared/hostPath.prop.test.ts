import { expect, test } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { isWindowsPath, joinPath, pathWithin, separatorOf, tildePath } from "./hostPath.ts";

const SEG = gen.constantFrom("a", "b", "code", "App", "src", "file.ts", "with space", "x-1");

const relPath = gen.array(SEG, { minLength: 1, maxLength: 4 }).map((parts) => parts.join("/"));

const posixDir = gen.oneOf(
  gen.constantFrom("/", "/tmp", "/home/ada"),
  gen
    .tuple(gen.array(SEG, { minLength: 1, maxLength: 3 }), gen.constantFrom("", "/"))
    .map(([parts, tail]) => `/${parts.join("/")}${tail}`)
);

const winDrive = gen.constantFrom("C:", "c:", "D:");

// Windows dirs spelled with backslashes, forward slashes, or both.
const windowsDir = gen.oneOf(
  gen.tuple(winDrive, gen.constantFrom("", "\\", "/")).map(([d, s]) => `${d}${s}`),
  gen
    .tuple(winDrive, gen.array(SEG, { minLength: 1, maxLength: 3 }), gen.constantFrom("", "\\"))
    .map(([drive, parts, tail]) => `${drive}\\${parts.join("\\")}${tail}`),
  gen
    .tuple(
      winDrive,
      gen.array(SEG, { minLength: 1, maxLength: 3 }),
      gen.constantFrom("", "/", "\\")
    )
    .map(([drive, parts, tail]) => `${drive}/${parts.join("/")}${tail}`),
  gen
    .tuple(gen.array(SEG, { minLength: 2, maxLength: 4 }), gen.constantFrom("", "\\"))
    .map(([parts, tail]) => `\\\\${parts.join("\\")}${tail}`)
);

const anyDir = gen.oneOf(posixDir, windowsDir);

propTest(
  "pathWithin(joinPath(d, r), d) recovers r in the Host's separator",
  property(anyDir, relPath, (dir, rel, cx) => {
    cx.collect(isWindowsPath(dir) ? "windows" : "posix");
    const joined = joinPath(dir, rel);
    const expected = separatorOf(dir) === "\\" ? rel.replaceAll("/", "\\") : rel;
    expect(pathWithin(joined, dir), "pathWithin-inverts-joinPath").toBe(expected);
  })
);

propTest(
  "pathWithin returns empty string for dir itself and null for a prefix-sharing sibling",
  property(
    gen.oneOf(
      gen.array(SEG, { minLength: 1, maxLength: 3 }).map((parts) => `/${parts.join("/")}`),
      gen.array(SEG, { minLength: 1, maxLength: 3 }).map((parts) => `C:\\${parts.join("\\")}`)
    ),
    gen.constantFrom("2", "x", "-other"),
    relPath,
    (dir, extra, rel) => {
      expect(pathWithin(dir, dir), "dir-within-itself-is-empty").toBe("");
      const sibling = joinPath(`${dir}${extra}`, rel);
      expect(pathWithin(sibling, dir), "sibling-is-outside-dir").toBeNull();
    }
  )
);

propTest(
  "tildePath shortens paths under home and leaves siblings untouched",
  property(
    gen.oneOf(
      gen.array(SEG, { minLength: 1, maxLength: 3 }).map((parts) => `/${parts.join("/")}`),
      gen.array(SEG, { minLength: 1, maxLength: 3 }).map((parts) => `C:\\${parts.join("\\")}`)
    ),
    relPath,
    (home, rel) => {
      const sep = separatorOf(home);
      const expectedRel = sep === "\\" ? rel.replaceAll("/", "\\") : rel;
      expect(tildePath(home, home), "home-itself-is-tilde").toBe("~");
      expect(tildePath(joinPath(home, rel), home), "child-starts-with-tilde").toBe(
        `~${sep}${expectedRel}`
      );
      const sibling = joinPath(`${home}x`, rel);
      expect(tildePath(sibling, home), "sibling-unchanged").toBe(sibling);
    }
  )
);

test("a forward-slash Windows dir contains what joinPath puts under it", () => {
  expect(pathWithin(joinPath("C:/a", "a"), "C:/a"), "pathWithin-inverts-joinPath").toBe("a");
});
