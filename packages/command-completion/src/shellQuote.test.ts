import { describe, expect, test } from "bun:test";
import { formatShellInsertValue } from "./shellQuote.ts";

describe("formatShellInsertValue", () => {
  test("escapes single-quoted apostrophes and backslashes safely for zsh, bash and fish", () => {
    expect(formatShellInsertValue("it's", "'")).toBe("it'\\''s");
    expect(formatShellInsertValue("a\\b", "'")).toBe("a'\\\\'b");
    expect(formatShellInsertValue("trailing\\", "'")).toBe("trailing'\\\\'");
    expect(formatShellInsertValue("a\\'b", "'")).toBe("a'\\\\''\\''b");
    expect(formatShellInsertValue("new\nline", "'")).toBe("new'$'\\n''line");
  });

  test("escapes double-quoted metacharacters safely across shells including history expansion", () => {
    expect(formatShellInsertValue("a$(touch pwn)", '"')).toBe("a\\$(touch pwn)");
    expect(formatShellInsertValue("x`backtick`y", '"')).toBe('x"\\`"backtick"\\`"y');
    expect(formatShellInsertValue("bang!1", '"')).toBe("bang\"'!'\"1");
    expect(formatShellInsertValue('a"b\\c', '"')).toBe('a\\"b\\\\c');
    expect(formatShellInsertValue("new\nline", '"')).toBe("new\"$'\\n'\"line");

    const zshPath = Bun.which("zsh");
    const bashPath = Bun.which("bash");

    expect(zshPath ?? bashPath).not.toBeNull();

    if (zshPath !== null) {
      const zsh = Bun.spawnSync([
        zshPath,
        "-o",
        "banghist",
        "-c",
        `printf %s "${formatShellInsertValue("bang!1", '"')}"`,
      ]);

      expect(zsh.exitCode).toBe(0);
      expect(zsh.stdout.toString()).toBe("bang!1");
    }

    if (bashPath !== null) {
      const bash = Bun.spawnSync([
        bashPath,
        "-H",
        "-c",
        `printf %s "${formatShellInsertValue("bang!1", '"')}"`,
      ]);

      expect(bash.exitCode).toBe(0);
      expect(bash.stdout.toString()).toBe("bang!1");
    }
  });

  test("escapes leading '=' in unquoted context without escaping mid-word or trailing '='", () => {
    expect(formatShellInsertValue("=ls", null)).toBe("\\=ls");
    expect(formatShellInsertValue("foo=bar", null)).toBe("foo=bar");
    expect(formatShellInsertValue("key=", null)).toBe("key=");
  });

  test("uses fish-native escapes when shell is 'fish'", () => {
    expect(formatShellInsertValue("it's", "'", "fish")).toBe("it\\'s");
    expect(formatShellInsertValue("a\\b", "'", "fish")).toBe("a\\\\b");
    expect(formatShellInsertValue("new\nline", "'", "fish")).toBe("new'\\n'line");
    expect(formatShellInsertValue("new\nline", '"', "fish")).toBe('new"\\n"line');
    expect(formatShellInsertValue("new\nline", null, "fish")).toBe("new\\nline");
    expect(formatShellInsertValue("x`backtick`y", '"', "fish")).toBe("x`backtick`y");
    expect(formatShellInsertValue("a$(touch pwn)", '"', "fish")).toBe("a\\$(touch pwn)");
    expect(formatShellInsertValue("fix;id", null, "fish")).toBe("fix\\;id");
  });

  test("keeps trailing slashes intact on folder paths", () => {
    expect(formatShellInsertValue("My Docs/", null)).toBe("My\\ Docs/");
    expect(formatShellInsertValue("it's dir/", "'")).toBe("it'\\''s dir/");
    expect(formatShellInsertValue("a$(id)/", '"')).toBe("a\\$(id)/");
  });
});
