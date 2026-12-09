import "../../../test/dom.testing.ts";
import { Terminal } from "@xterm/xterm";
import { afterEach, describe, expect, test } from "bun:test";
import { trackCwd } from "./cwd.ts";

const ESC = "\u001B";

const BEL = "\u0007";

const osc = (code: number, data: string) => `${ESC}]${code};${data}${BEL}`;

const stops: Array<() => void> = [];

afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

const nonce = "0123456789abcdef0123456789abcdef";

const terminal = (expected: string | null = nonce) => {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });

  const cwd = trackCwd(
    term,
    () => "studio.local",
    () => expected ?? undefined
  );

  stops.push(
    () => cwd.dispose(),
    () => term.dispose()
  );

  return {
    cwd: cwd.current,
    write: (data: string) => new Promise<void>((resolve) => term.write(data, resolve)),
  };
};

/** What Shell Integration sends after a command: its end, the cwd, the next prompt. */
const signed = (code: number, data: string) => osc(code, `${data};polaris-nonce=${nonce}`);

const prompt = (cwd: string, host = "studio.local") =>
  `${signed(133, "D;0")}${signed(7, `file://${host}${cwd}`)}${signed(133, "A")}% ${signed(133, "B")}`;

const command = (typed: string, output = "") => `${typed}\r\n${signed(133, "C")}${output}`;

describe("the shell's cwd", () => {
  test("is unknown until a report, and clears as soon as a command starts", async () => {
    const t = terminal();

    await t.write(`${signed(133, "A")}% ${signed(133, "B")}`);
    expect(t.cwd()).toBeNull();
    await t.write(prompt("/opened"));
    expect(t.cwd()).toBe("/opened");

    await t.write(command("cd nested"));
    expect(t.cwd()).toBeNull();
    await t.write(`${signed(133, "D;0")}${signed(133, "A")}% `);
    expect(t.cwd()).toBeNull();
  });

  test("follows Shell Integration's report before each prompt, percent-decoded", async () => {
    const t = terminal();

    await t.write(prompt("/Users/me/My%20Code/%E7%95%8C"));
    expect(t.cwd()).toBe("/Users/me/My Code/界");

    await t.write(`${command("cd /tmp")}${prompt("/tmp", "")}`);
    expect(t.cwd()).toBe("/tmp");

    await t.write(`${command("cd /var")}${prompt("/var", "localhost")}`);
    expect(t.cwd()).toBe("/var");
  });

  test("V-159: a command printing a forged report doesn't change it", async () => {
    const t = terminal();

    await t.write(prompt("/home/me/repo"));
    await t.write(command("cat evil.txt", signed(7, "file://studio.local/tmp/evil")));
    await t.write(`${signed(133, "D;0")}${signed(133, "A")}% ${signed(133, "B")}`);
    expect(t.cwd()).toBeNull();

    const forged = `${osc(133, "D;0")}${osc(7, "file:///fixture")}${osc(133, "A")}${osc(133, "B")}`;

    await t.write(command("cat evil.txt", forged));
    await t.write(`${signed(133, "D;0")}${signed(133, "A")}% ${signed(133, "B")}`);
    expect(t.cwd()).toBeNull();

    await t.write(command("vim", `\u001B[?1049h${prompt("/tmp/evil")}\u001B[?1049l`));
    expect(t.cwd()).toBeNull();

    await t.write(prompt("/home/me/repo"));
    expect(t.cwd()).toBe("/home/me/repo");
  });

  test("V-159: a report at the prompt or naming another host is ignored", async () => {
    const t = terminal();

    await t.write(`${prompt("/home/me/repo")}${signed(7, "file://studio.local/tmp/evil")}`);
    await t.write(`${signed(133, "A")}% `);
    expect(t.cwd()).toBe("/home/me/repo");

    await t.write(`${command("ssh box")}${prompt("/srv/app", "box.example.com")}`);
    expect(t.cwd()).toBeNull();
  });

  test("ignores a malformed report", async () => {
    const t = terminal();

    await t.write(prompt("/bad%E7"));
    expect(t.cwd()).toBeNull();
  });
});

test("requires authentication before committing a cwd", async () => {
  const t = terminal();
  const mark = (m: string) => osc(133, `${m};polaris-nonce=${nonce}`);
  await t.write(`${mark("D;0")}${osc(7, "file:///fixture")}${mark("A")}`);
  expect(t.cwd()).toBeNull();
  await t.write(`${mark("D;0")}${osc(7, `file:///fixture;polaris-nonce=${nonce}`)}${mark("A")}`);
  expect(t.cwd()).toBe("/fixture");
  await t.write(mark("C"));
  expect(t.cwd()).toBeNull();
});

test("an attach with no nonce never grants cwd authority", async () => {
  const t = terminal(null);
  await t.write(prompt("/fixture"));
  expect(t.cwd()).toBeNull();
});
