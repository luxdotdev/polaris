import { describe, expect, test } from "bun:test";
import { formatShellInsertValue } from "./shellQuote.ts";

describe("formatShellInsertValue", () => {
  test("escapes single-quoted apostrophes and backslashes safely for zsh, bash and fish", () => {
    expect(formatShellInsertValue("it's", "'")).toBe("it'\\''s");
    expect(formatShellInsertValue("a\\b", "'")).toBe("a'\\\\'b");
    expect(formatShellInsertValue("trailing\\", "'")).toBe("trailing'\\\\'");
    expect(formatShellInsertValue("a\\'b", "'")).toBe("a'\\\\''\\''b");
  });

  test("escapes double-quoted metacharacters safely across shells including history expansion", () => {
    expect(formatShellInsertValue("a$(touch pwn)", '"')).toBe("a\\$(touch pwn)");
    expect(formatShellInsertValue("x`backtick`y", '"')).toBe('x"\\`"backtick"\\`"y');
    expect(formatShellInsertValue("bang!1", '"')).toBe("bang\"'!'\"1");
    expect(formatShellInsertValue('a"b\\c', '"')).toBe('a\\"b\\\\c');

    const zshPath = Bun.which("zsh");
    const bashPath = Bun.which("bash");

    expect(zshPath ?? bashPath).not.toBeNull();

    const escaped = formatShellInsertValue("bang!1", '"');

    const env = { PATH: process.env.PATH ?? "/usr/bin:/bin", LC_ALL: "C" };

    if (zshPath !== null) {
      const zsh = Bun.spawnSync([zshPath, "-f", "-o", "banghist", "-c", `printf %s "${escaped}"`], {
        env,
      });

      expect(zsh.exitCode).toBe(0);
      expect(zsh.stdout.toString()).toBe("bang!1");
    }

    if (bashPath !== null) {
      const bash = Bun.spawnSync(
        [bashPath, "--norc", "--noprofile", "-H", "-c", `printf %s "${escaped}"`],
        { env }
      );

      expect(bash.exitCode).toBe(0);
      expect(bash.stdout.toString()).toBe("bang!1");
    }
  });

  test("escapes leading '=' in unquoted context without escaping mid-word or trailing '='", () => {
    expect(formatShellInsertValue("=ls", null)).toBe("\\=ls");
    expect(formatShellInsertValue("foo=bar", null)).toBe("foo=bar");
    expect(formatShellInsertValue("key=", null)).toBe("key=");
  });

  test("rejects control characters, lone surrogates and Unicode line separators in every quote context", () => {
    const unsafe = [
      "new\nline",
      "tab\there",
      "cr\rhere",
      "nul\0byte",
      "esc\u001bseq",
      "del\u007fchar",
      "c1\u0085nel",
      "line\u2028sep",
      "para\u2029sep",
      "lone\uD800surrogate",
    ];

    for (const value of unsafe) {
      expect(formatShellInsertValue(value, null)).toBeNull();
      expect(formatShellInsertValue(value, "'")).toBeNull();
      expect(formatShellInsertValue(value, '"')).toBeNull();
    }
  });

  test("keeps trailing slashes intact on folder paths", () => {
    expect(formatShellInsertValue("My Docs/", null)).toBe("My\\ Docs/");
    expect(formatShellInsertValue("it's dir/", "'")).toBe("it'\\''s dir/");
    expect(formatShellInsertValue("a$(id)/", '"')).toBe("a\\$(id)/");
  });
});
