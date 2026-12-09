import "../../../test/dom.testing.ts";
import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, test } from "bun:test";
import { promptReadingOf, registerPromptReader } from "./index.ts";
import { parseBufferReport } from "./parse.ts";

const ESC = "\u001B";

const BEL = "\u0007";

const mark = (m: string) => `${ESC}]133;${m}${BEL}`;

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const report = (cursor: number, text: string) => `${ESC}]6973;buffer;${cursor};${b64(text)}${BEL}`;

const left = (n: number) => `${ESC}[${n}D`;

/** zsh with an RPROMPT: zle draws it at the right edge, then returns to the end of PS1. */
const zshPrompt = (cols: number, rprompt: string) =>
  `${mark("A")}~/code ❯ ${mark("B")}${ESC}[${cols - 1 - rprompt.length - 9}C${rprompt}\r${ESC}[9C`;

const stops: Array<() => void> = [];

let next = 0;

const terminal = (cols = 40, rows = 6) => {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
  const id = `t${next++}`;

  stops.push(registerPromptReader("host", id, term), () => term.dispose());

  return {
    term,
    write: (data: string) => new Promise<void>((resolve) => term.write(data, resolve)),
    reading: () => promptReadingOf("host", id),
  };
};

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

describe("the prompt reader", () => {
  test("zsh with a right prompt: the buffer report is the line", async () => {
    const t = terminal();

    await t.write(`${zshPrompt(40, "main 12:00")}git sta${report(7, "git sta")}`);

    expect(t.reading()).toEqual({
      atPrompt: true,
      line: "git sta",
      cursor: 7,
      anchor: { col: 16, row: 0 },
    });
  });

  test("zsh with a right prompt and no report: the right prompt is left out", async () => {
    const t = terminal();

    await t.write(`${zshPrompt(40, "main 12:00")}git sta`);

    expect(t.reading()).toMatchObject({ atPrompt: true, line: "git sta", cursor: 7 });
  });

  test("the cursor inside the line, right prompt still drawn", async () => {
    const t = terminal();

    await t.write(`${zshPrompt(40, "main 12:00")}git  status${left(6)}`);

    expect(t.reading()).toMatchObject({ line: "git  status", cursor: 5 });
  });

  test("the report wins when it disagrees with the buffer", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}ls -l${report(2, "ls -la")}`);

    expect(t.reading()).toMatchObject({ atPrompt: true, line: "ls -la", cursor: 2 });
  });

  test("a multi-line prompt reads only the input row", async () => {
    const t = terminal();

    await t.write(`out\r\n${mark("A")}~/code on main\r\n❯ ${mark("B")}npm run b`);

    expect(t.reading()).toEqual({
      atPrompt: true,
      line: "npm run b",
      cursor: 9,
      anchor: { col: 11, row: 2 },
    });
  });

  test("a long line wrapped over three rows", async () => {
    const t = terminal(20);
    const typed = "git commit -m 'a message long enough to wrap twice'";

    await t.write(`${mark("A")}$ ${mark("B")}${typed}`);

    expect(t.reading()).toMatchObject({ atPrompt: true, line: typed, cursor: typed.length });

    await t.write(`${ESC}[2A${ESC}[6G`);

    expect(t.reading()).toMatchObject({ line: typed, cursor: 3 });
  });

  test("trailing spaces before the cursor are part of the line", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}git `);

    expect(t.reading()).toMatchObject({ line: "git ", cursor: 4 });
  });

  test("the cursor counts code points over wide characters", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}echo 日本 x${left(2)}`);

    expect(t.reading()).toMatchObject({ line: "echo 日本 x", cursor: 7 });
  });

  test("the alternate screen is never at a prompt", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}vim${ESC}[?1049h`);

    expect(t.reading().atPrompt).toBe(false);

    await t.write(`${ESC}[?1049l`);

    expect(t.reading()).toMatchObject({ atPrompt: true, line: "vim" });
  });

  test("no marks, or the marks of a running command, are not at a prompt", async () => {
    const t = terminal();

    await t.write("user@remote:~$ ls -la");

    expect(t.reading().atPrompt).toBe(false);

    await t.write(`\r\n${mark("A")}$ ${mark("B")}cat${mark("C")}`);

    expect(t.reading().atPrompt).toBe(false);

    await t.write(`\r\ntyped into cat${mark("D;0")}`);

    expect(t.reading().atPrompt).toBe(false);
  });

  test("a cursor off the input row, like a continuation line, is not read without a report", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}echo "a\r\nquote> b`);

    expect(t.reading().atPrompt).toBe(false);

    await t.write(report(9, 'echo "a\nb'));

    expect(t.reading()).toMatchObject({ atPrompt: true, line: 'echo "a\nb', cursor: 9 });
  });

  test("a reset forgets the prompt", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}ls`);
    t.term.reset();

    expect(t.reading().atPrompt).toBe(false);
  });

  test("the anchor follows scrolling and is null off screen", async () => {
    const t = terminal(40, 3);

    await t.write(`${"x\r\n".repeat(5)}${mark("A")}$ ${mark("B")}ls`);

    expect(t.reading().anchor).toEqual({ col: 4, row: 2 });

    t.term.scrollLines(-3);

    expect(t.reading()).toMatchObject({ atPrompt: true, anchor: null });
  });
});

describe("buffer reports", () => {
  test.each([
    ["an empty buffer", "buffer;0;", { text: "", cursor: 0 }],
    ["UTF-8 text", `buffer;3;${b64("cd é")}`, { text: "cd é", cursor: 3 }],
  ])("%s parses", (_, data, expected) => {
    expect(parseBufferReport(data)).toEqual(expected);
  });

  test.each([
    ["another kind", `cwd;0;${b64("x")}`],
    ["a cursor past the end", `buffer;3;${b64("ab")}`],
    ["a negative cursor", `buffer;-1;${b64("ab")}`],
    ["an extra field", `buffer;0;${b64("ab")};x`],
    ["a missing field", "buffer;0"],
    ["not base64", "buffer;0;a*b"],
    ["invalid UTF-8", `buffer;0;${btoa("ÿþ")}`],
    ["an oversized report", `buffer;0;${"A".repeat(70_000)}`],
  ])("%s is dropped", (_, data) => {
    expect(parseBufferReport(data)).toBeNull();
  });
});
