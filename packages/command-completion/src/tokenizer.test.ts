import { describe, expect, test } from "bun:test";
import { tokenize } from "./tokenizer.ts";

describe("tokenize", () => {
  test("splits basic command and tracks cursor offsets", () => {
    const result = tokenize("git che", 7);

    expect(result.command).toBe("git");
    expect(result.tokens).toEqual(["git", "che"]);
    expect(result.currentTokenIndex).toBe(1);
    expect(result.currentToken).toEqual({
      value: "che",
      raw: "che",
      start: 4,
      end: 7,
      quote: null,
    });
    expect(result.atCommandPosition).toBe(false);
  });

  test("adds an empty current token after trailing whitespace", () => {
    const result = tokenize("git   ", 6);

    expect(result.command).toBe("git");
    expect(result.tokens).toEqual(["git", ""]);
    expect(result.currentTokenIndex).toBe(1);
    expect(result.currentToken).toEqual({
      value: "",
      raw: "",
      start: 6,
      end: 6,
      quote: null,
    });
    expect(result.atCommandPosition).toBe(false);
  });

  test("slices at cursor in the middle of a line", () => {
    const result = tokenize("git che --all && npm test", 7);

    expect(result.command).toBe("git");
    expect(result.tokens).toEqual(["git", "che"]);
    expect(result.currentToken.start).toBe(4);
    expect(result.currentToken.end).toBe(7);
  });

  test("marks command position when still typing the command word", () => {
    expect(tokenize("", 0)).toMatchObject({
      command: null,
      tokens: [""],
      atCommandPosition: true,
    });

    expect(tokenize("git", 3)).toMatchObject({
      command: "git",
      tokens: ["git"],
      atCommandPosition: true,
    });
  });

  test("handles single quotes, double quotes, escapes and adjacent segments", () => {
    const quoted = tokenize('git commit -m "hello \\"world\\"" --opt=\'a b\'', 42);

    expect(quoted.tokens).toEqual(["git", "commit", "-m", 'hello "world"', "--opt=a b"]);

    const escaped = tokenize("echo hello\\ world a\\;b", 22);

    expect(escaped.tokens).toEqual(["echo", "hello world", "a;b"]);

    const unclosed = tokenize('git commit -m "work in prog', 27);

    expect(unclosed.currentToken).toEqual({
      value: "work in prog",
      raw: '"work in prog',
      start: 14,
      end: 27,
      quote: '"',
      hasQuotedEquals: true,
    });
  });

  test("starts a new command on &&, ||, |, |&, ; and newlines outside quotes", () => {
    expect(tokenize("echo hi && git che")).toMatchObject({
      command: "git",
      tokens: ["git", "che"],
      segmentStart: 10,
    });

    expect(tokenize("ps aux | grep node")).toMatchObject({
      command: "grep",
      tokens: ["grep", "node"],
    });

    expect(tokenize("cd repo; npm run")).toMatchObject({
      command: "npm",
      tokens: ["npm", "run"],
    });

    expect(tokenize("false || docker ps")).toMatchObject({
      command: "docker",
      tokens: ["docker", "ps"],
    });

    expect(tokenize("echo a\ngit st")).toMatchObject({
      command: "git",
      tokens: ["git", "st"],
    });

    const quotedSep = tokenize('echo "a && b | c; d" next');

    expect(quotedSep.command).toBe("echo");
    expect(quotedSep.tokens).toEqual(["echo", "a && b | c; d", "next"]);
  });

  test("does not split commands on file-descriptor redirections", () => {
    const redirected = tokenize("git status 2>&1 | grep mod");

    expect(redirected.command).toBe("grep");
    expect(redirected.tokens).toEqual(["grep", "mod"]);

    const singleCmd = tokenize("git status 2>&1 --sh");

    expect(singleCmd.command).toBe("git");
    expect(singleCmd.tokens).toEqual(["git", "status", "--sh"]);
  });

  test("extracts leading environment variable assignments", () => {
    const result = tokenize('NODE_ENV=production FOO="bar baz" npm run dev');

    expect(result.command).toBe("npm");
    expect(result.tokens).toEqual(["npm", "run", "dev"]);
    expect(result.envAssignments).toEqual([
      { name: "NODE_ENV", value: "production", raw: "NODE_ENV=production", start: 0, end: 19 },
      { name: "FOO", value: "bar baz", raw: 'FOO="bar baz"', start: 20, end: 33 },
    ]);

    const partial = tokenize("NODE_ENV=prod");

    expect(partial.command).toBeNull();
    expect(partial.atCommandPosition).toBe(true);

    const quotedFirst = tokenize('"FOO=bar" arg');

    expect(quotedFirst.command).toBe("FOO=bar");
    expect(quotedFirst.envAssignments).toEqual([]);
  });

  test("resolves basename for path-qualified executables", () => {
    const result = tokenize("/usr/local/bin/git che");

    expect(result.command).toBe("git");
    expect(result.tokens).toEqual(["/usr/local/bin/git", "che"]);
  });

  test("extends currentToken.end to the full token when the cursor is mid-token", () => {
    const midWord = tokenize("git checkout", 9);

    expect(midWord.tokens).toEqual(["git", "check"]);
    expect(midWord.currentToken).toEqual({
      value: "check",
      raw: "check",
      start: 4,
      end: 12,
      quote: null,
      rawSuffix: "out",
    });

    const midQuoted = tokenize('cd "foo bar/next"', 14);

    expect(midQuoted.currentToken).toEqual({
      value: "foo bar/ne",
      raw: '"foo bar/ne',
      start: 3,
      end: 17,
      quote: '"',
      hasQuotedEquals: true,
      rawSuffix: 'xt"',
    });

    const beforeWord = tokenize("git checkout", 4);

    expect(beforeWord.currentToken).toEqual({
      value: "",
      raw: "",
      start: 4,
      end: 12,
      quote: null,
      rawSuffix: "checkout",
    });

    const beforeSpace = tokenize("git  checkout", 4);

    expect(beforeSpace.currentToken).toEqual({
      value: "",
      raw: "",
      start: 4,
      end: 4,
      quote: null,
    });
  });

  test("skips redirection operands instead of consuming them as args or commands", () => {
    expect(tokenize("git >out che")).toMatchObject({
      command: "git",
      tokens: ["git", "che"],
    });

    expect(tokenize(">out git che")).toMatchObject({
      command: "git",
      tokens: ["git", "che"],
    });

    expect(tokenize("git status > out.txt --sh")).toMatchObject({
      command: "git",
      tokens: ["git", "status", "--sh"],
    });

    expect(tokenize("git status 2>err.log --sh")).toMatchObject({
      command: "git",
      tokens: ["git", "status", "--sh"],
    });

    expect(tokenize('git >"my out.txt" che')).toMatchObject({
      command: "git",
      tokens: ["git", "che"],
    });

    const editingTarget = tokenize("git status >out");

    expect(editingTarget.tokens).not.toContain("out");
    expect(editingTarget.atRedirectOperand).toBe(true);

    const afterTarget = tokenize("git status >out ");

    expect(afterTarget.tokens).toEqual(["git", "status", ""]);
    expect(afterTarget.atRedirectOperand).toBeUndefined();
  });
});
