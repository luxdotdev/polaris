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

const terminal = () => {
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });
  const cwd = trackCwd(term, () => "studio.local");

  stops.push(
    () => cwd.dispose(),
    () => term.dispose()
  );

  return {
    cwd: () => cwd.current("/opened"),
    write: (data: string) => new Promise<void>((resolve) => term.write(data, resolve)),
  };
};

/** What Shell Integration sends after a command: its end, the cwd, the next prompt. */
const prompt = (cwd: string, host = "studio.local") =>
  `${osc(133, "D;0")}${osc(7, `file://${host}${cwd}`)}${osc(133, "A")}% ${osc(133, "B")}`;

const command = (typed: string, output = "") => `${typed}\r\n${osc(133, "C")}${output}`;

describe("the shell's cwd", () => {
  test("is the folder the Terminal opened in until a command runs, then unknown", async () => {
    const t = terminal();

    await t.write(`${osc(133, "A")}% ${osc(133, "B")}`);
    expect(t.cwd()).toBe("/opened");

    await t.write(`${command("cd nested")}${osc(133, "D;0")}${osc(133, "A")}% `);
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
    await t.write(command("cat evil.txt", osc(7, "file://studio.local/tmp/evil")));
    await t.write(`${osc(133, "D;0")}${osc(133, "A")}% ${osc(133, "B")}`);
    expect(t.cwd()).toBeNull();

    const forged = `${osc(133, "D;0")}${osc(7, "file://studio.local/tmp/evil")}`;

    await t.write(command("cat evil.txt", forged));
    await t.write(`${osc(133, "D;0")}${osc(133, "A")}% ${osc(133, "B")}`);
    expect(t.cwd()).toBeNull();

    await t.write(command("vim", `\u001B[?1049h${prompt("/tmp/evil")}\u001B[?1049l`));
    expect(t.cwd()).toBeNull();

    await t.write(prompt("/home/me/repo"));
    expect(t.cwd()).toBe("/home/me/repo");
  });

  test("V-159: a report at the prompt or naming another host is ignored", async () => {
    const t = terminal();

    await t.write(`${prompt("/home/me/repo")}${osc(7, "file://studio.local/tmp/evil")}`);
    await t.write(`${osc(133, "A")}% `);
    expect(t.cwd()).toBe("/home/me/repo");

    await t.write(`${command("ssh box")}${prompt("/srv/app", "box.example.com")}`);
    expect(t.cwd()).toBeNull();
  });

  test("ignores a malformed report", async () => {
    const t = terminal();

    await t.write(prompt("/bad%E7"));
    expect(t.cwd()).toBe("/opened");
  });
});
