import "../../../test/dom.testing.ts";
import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, test } from "bun:test";
import bash from "./fixtures/bash.json";
import fish from "./fixtures/fish.json";
import zsh from "./fixtures/zsh.json";
import { promptReadingOf, registerPromptReader } from "./index.ts";
import { parseBufferReport } from "./parse.ts";

const ESC = "\u001B";

const BEL = "\u0007";

const mark = (m: string) => `${ESC}]133;${m};polaris-nonce=${nonce}${BEL}`;

const b64 = (text: string) => btoa(String.fromCharCode(...new TextEncoder().encode(text)));

const report = (cursor: number, text: string) =>
  `${ESC}]6973;buffer;${cursor};${b64(text)};polaris-nonce=${nonce}${BEL}`;

const left = (n: number) => `${ESC}[${n}D`;

/** zsh with an RPROMPT: zle draws it at the right edge, then returns to the end of PS1. */
const zshPrompt = (cols: number, rprompt: string) =>
  `${mark("A")}~/code ❯ ${mark("B")}${ESC}[${cols - 1 - rprompt.length - 9}C${rprompt}\r${ESC}[9C`;

const stops: Array<() => void> = [];

let next = 0;

const nonce = "0123456789abcdef0123456789abcdef";

const terminal = (cols = 40, rows = 6, expected: string | null = nonce) => {
  const term = new Terminal({ cols, rows, allowProposedApi: true, scrollback: 100 });
  const id = `t${next++}`;

  stops.push(
    registerPromptReader("host", id, term, () => expected ?? undefined),
    () => term.dispose()
  );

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
  test("zsh with a right prompt: the command line excludes the right prompt", async () => {
    const t = terminal();

    await t.write(`${zshPrompt(40, "main 12:00")}git sta${report(7, "git sta")}`);

    expect(t.reading()).toMatchObject({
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

  test("a readable buffer wins when a report disagrees", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}ls -l${report(2, "ls -la")}`);

    expect(t.reading()).toMatchObject({ atPrompt: true, line: "ls -l", cursor: 5 });
  });

  test("a line is confirmed only while the shell's own report shows it", async () => {
    const t = terminal();
    const redraw = "\r\x1b[2C\x1b[K";

    await t.write(`${mark("A")}$ ${mark("B")}foo/bar${report(7, "foo/bar")}`);
    expect(t.reading()).toMatchObject({ line: "foo/bar", confirmed: true });
    // Alt+Backspace left `foo/`; output then blanks the line without the nonce.
    await t.write(`${report(4, "foo/")}${redraw}foo/`);
    expect(t.reading()).toMatchObject({ line: "foo/", confirmed: true });
    await t.write(redraw);
    expect(t.reading()).toMatchObject({ line: "", cursor: 0, confirmed: false });
    await t.write(report(0, ""));
    expect(t.reading()).toMatchObject({ line: "", cursor: 0, confirmed: true });
  });

  test("a multi-line prompt reads only the input row", async () => {
    const t = terminal();

    await t.write(`out\r\n${mark("A")}~/code on main\r\n❯ ${mark("B")}npm run b`);

    expect(t.reading()).toMatchObject({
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

  test("a wide character wrapped at the right edge leaves no space in the line", async () => {
    const t = terminal(12);

    await t.write(`${mark("A")}$ ${mark("B")}cat abcde界`);

    expect(t.reading()).toMatchObject({ line: "cat abcde界", cursor: 10 });

    await t.write(left(2));

    expect(t.reading()).toMatchObject({ line: "cat abcde界", cursor: 9 });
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

const sgr = (codes: string) => `${ESC}[${codes}m`;

/** A prompt with `typed` at the cursor and `after` drawn in `style` after it. */
const drawnAfter = (typed: string, style: string, after: string) =>
  `${mark("A")}$ ${mark("B")}${typed}${sgr(style)}${after}${sgr("0")}${left(after.length)}`;

describe("autosuggestion ghost text", () => {
  test("zsh: a report ending at the cursor makes the rest ghost text, whatever its colour", async () => {
    const t = terminal();

    await t.write(`${drawnAfter('ls "rea', "36;4", 'dme.md"')}${report(7, 'ls "rea')}`);

    expect(t.reading()).toMatchObject({ atPrompt: true, line: 'ls "rea', cursor: 7 });
  });

  test.each([
    ["fish 3's default 555 on 256 colours", "38;5;240"],
    ["fish 3's default 555 in true colour", "38;2;85;85;85"],
    ["fish's brblack", "90"],
    ["zsh-autosuggestions' fg=8", "38;5;8"],
    ["a dim style", "2"],
  ])("without a report, %s after the cursor is ghost text", async (_, style) => {
    const t = terminal();

    await t.write(drawnAfter('ls "rea', style, 'dme.md"'));

    expect(t.reading()).toMatchObject({ atPrompt: true, line: 'ls "rea', cursor: 7 });
  });

  test.each([
    ["the default colour", "0"],
    ["a non-grey highlight", "36"],
    ["light grey", "38;2;220;220;220"],
  ])("real text after the cursor in %s stays mid-word", async (_, style) => {
    const t = terminal();

    await t.write(drawnAfter('ls "rea', style, 'dme.md"'));

    expect(t.reading()).toMatchObject({ line: 'ls "readme.md"', cursor: 7 });
  });

  test("grey text after the cursor in the style before it stays mid-word", async () => {
    const t = terminal();

    await t.write(`${mark("A")}$ ${mark("B")}${sgr("90")}# a comment${sgr("0")}${left(3)}`);

    expect(t.reading()).toMatchObject({ line: "# a comment", cursor: 8 });
  });

  test("grey text after the cursor in two styles stays mid-word", async () => {
    const t = terminal();

    await t.write(
      `${mark("A")}$ ${mark("B")}ls ${sgr("90")}rea${sgr("2")}dme${sgr("0")}${left(6)}`
    );

    expect(t.reading()).toMatchObject({ line: "ls readme", cursor: 3 });
  });

  test("a report of the whole drawn line keeps grey text after the cursor", async () => {
    const t = terminal();

    await t.write(`${drawnAfter('ls "rea', "90", 'dme.md"')}${report(7, 'ls "readme.md"')}`);

    expect(t.reading()).toMatchObject({ line: 'ls "readme.md"', cursor: 7 });
  });

  test("ghost text wrapping to the next row is left out", async () => {
    const t = terminal(12);

    await t.write(
      `${mark("A")}$ ${mark("B")}cat ${sgr("90")}a-long-file-name${sgr("0")}${ESC}[1;7H`
    );

    expect(t.reading()).toMatchObject({ line: "cat ", cursor: 4 });
  });
});

const recordedMarks = (raw: string) =>
  raw.replace(
    new RegExp(`(${ESC}\\](?:133|6973);[^${BEL}]*)${BEL}`, "g"),
    `$1;polaris-nonce=${nonce}${BEL}`
  );

describe.each([
  ["zsh", zsh],
  ["bash", bash],
  ["fish", fish],
] as const)("recorded %s Terminal", (shell, recording) => {
  const open = async () => {
    const t = terminal(recording.cols, recording.rows);

    await t.write(recordedMarks(recording.prompt));

    return t;
  };

  test("a multi-line prompt and an insertion inside the input", async () => {
    const t = await open();

    expect(t.reading()).toMatchObject({
      atPrompt: true,
      line: "",
      cursor: 0,
      anchor: { col: 2, row: 1 },
    });
    await t.write(recordedMarks(recording.edit.typed));
    expect(t.reading()).toMatchObject({ line: "git stus", cursor: 8 });
    await t.write(recordedMarks(recording.edit.left));
    expect(t.reading()).toMatchObject({ line: "git stus", cursor: 6 });
    await t.write(recordedMarks(recording.edit.insert));
    expect(t.reading()).toMatchObject({
      atPrompt: true,
      line: "git status",
      cursor: 8,
      anchor: { col: 10, row: 1 },
    });

    if (shell === "zsh")
      expect(t.term.buffer.active.getLine(1)?.translateToString(true)).toEndWith("main");
  });

  test("a long line continues across three rows", async () => {
    const t = await open();
    const line = "git commit -m 'a message long enough to wrap twice'";

    await t.write(recordedMarks(recording.wrap.typed));
    expect(t.reading()).toMatchObject({
      atPrompt: true,
      line,
      cursor: line.length,
      anchor: { row: 3 },
    });
    await t.write(recordedMarks(recording.wrap.home));
    expect(t.reading()).toMatchObject({ atPrompt: true, line, cursor: 0 });
    await t.write(recordedMarks(recording.wrap.right));
    expect(t.reading()).toMatchObject({
      atPrompt: true,
      line,
      cursor: 3,
      anchor: { col: 5, row: 1 },
    });
  });

  test("a quote continuation needs a fresh multi-line buffer report", async () => {
    const t = await open();

    await t.write(recordedMarks(recording.quote.typed));
    expect(t.reading()).toMatchObject({ atPrompt: true, line: 'echo "a', cursor: 7 });
    await t.write(recordedMarks(recording.quote.enter));
    expect(t.reading().atPrompt).toBe(false);
    await t.write(recordedMarks(recording.quote.continue));

    if (shell === "fish")
      expect(t.reading()).toMatchObject({ atPrompt: true, line: 'echo "a\nb', cursor: 9 });
    else expect(t.reading().atPrompt).toBe(false);
  });
});

test("recorded Fish Ctrl-W reads the visible edit without a new report", async () => {
  const t = terminal(fish.cols, fish.rows);

  await t.write(recordedMarks(fish.prompt));
  await t.write(recordedMarks(fish.erase.typed));
  expect(t.reading()).toMatchObject({ atPrompt: true, line: "echo test", cursor: 9 });
  await t.write(fish.erase.word);
  expect(t.reading()).toMatchObject({
    atPrompt: true,
    line: "echo ",
    cursor: 5,
    anchor: { col: 7, row: 1 },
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

test("does not read unauthenticated marks or buffer reports", async () => {
  const t = terminal();
  const bare = (m: string) => `${ESC}]133;${m}${BEL}`;
  const signed = (m: string) => bare(`${m};polaris-nonce=${nonce}`);
  await t.write(`${bare("A")}$ ${bare("B")}ls`);
  expect(t.reading().atPrompt).toBe(false);
  await t.write(`\r\n${signed("A")}$ ${signed("B")}echo "a\r\nquote> b`);
  await t.write(`${ESC}]6973;buffer;9;${b64('echo "a\nb')}${BEL}`);
  expect(t.reading().atPrompt).toBe(false);
  await t.write(`${ESC}]6973;buffer;9;${b64('echo "a\nb')};polaris-nonce=${nonce}${BEL}`);
  expect(t.reading()).toMatchObject({ atPrompt: true, line: 'echo "a\nb' });
});

test("an older Daemon can still supply prompt input for static matches", async () => {
  const t = terminal(40, 6, null);
  await t.write(`${ESC}]133;A${BEL}$ ${ESC}]133;B${BEL}git ch`);
  expect(t.reading()).toMatchObject({ atPrompt: true, line: "git ch" });
});
