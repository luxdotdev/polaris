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
  const cwd = trackCwd(term);

  stops.push(
    () => cwd.dispose(),
    () => term.dispose()
  );

  return {
    cwd: () => cwd.current("/opened"),
    write: (data: string) => new Promise<void>((resolve) => term.write(data, resolve)),
  };
};

describe("the shell's cwd", () => {
  test("is the folder the Terminal opened in until a command runs", async () => {
    const t = terminal();

    await t.write(`${osc(133, "A")}$ ${osc(133, "B")}`);
    expect(t.cwd()).toBe("/opened");

    await t.write(`cd nested\r\n${osc(133, "C")}`);
    expect(t.cwd()).toBeNull();
  });

  test("follows OSC 7, percent-decoded, and is unknown after a cd until the next report", async () => {
    const t = terminal();

    await t.write(osc(7, "file://my-host/Users/me/My%20Code/%E7%95%8C"));
    expect(t.cwd()).toBe("/Users/me/My Code/界");

    await t.write(`${osc(133, "C")}${osc(133, "D;0")}${osc(133, "A")}$ `);
    expect(t.cwd()).toBeNull();

    await t.write(`${osc(7, "file://my-host/tmp")}${osc(133, "A")}`);
    expect(t.cwd()).toBe("/tmp");
  });

  test("ignores a malformed report", async () => {
    const t = terminal();

    await t.write(osc(7, "file://my-host/bad%E7"));
    expect(t.cwd()).toBe("/opened");
  });
});
