import "../../../test/dom.testing.ts";
import { preloadSpec } from "@polaris/command-completion";
import { act, cleanup, render, screen } from "@testing-library/react";
import { Terminal } from "@xterm/xterm";
import { afterEach, beforeAll, expect, test } from "bun:test";
import { createRef } from "react";
import { settingsStore } from "../../settings/store.ts";
import { registerPromptReader } from "../prompt/index.ts";
import { CompletionPopup } from "./CompletionPopup.tsx";
import { createPromptRecovery } from "./recovery.ts";
import { attachCompletion } from "./index.ts";

const ESC = "\u001B";

const mark = (m: string) => `${ESC}]133;${m}\u0007`;

const stops: Array<() => void> = [];

beforeAll(async () => {
  await preloadSpec("git");
});

afterEach(() => {
  cleanup();

  for (const stop of stops.splice(0)) stop();
});

/** A terminal at a prompt reading `line`, its popup rendered; returns the live region. */
const promptWith = async (line: string) => {
  settingsStore.setState({ commandCompletion: true });
  const term = new Terminal({ cols: 40, rows: 6, allowProposedApi: true });

  const attached = attachCompletion("host", "t1", term, () => undefined, {
    heldKeys: new Set(),
    recovery: createPromptRecovery(),
    hostName: () => null,
    canStartPrompt: () => true,
  });

  stops.push(registerPromptReader("host", "t1", term), attached.dispose, () => term.dispose());
  render(<CompletionPopup hostKey="host" terminalId="t1" surface={createRef()} />);

  await act(async () => {
    await new Promise<void>((resolve) => term.write(`${mark("A")}$ ${mark("B")}${line}`, resolve));
    await new Promise((resolve) => requestAnimationFrame(resolve));
  });

  return { term, status: screen.getByRole("status") };
};

test("the selected suggestion is announced while focus stays in the terminal", async () => {
  const { status } = await promptWith("git che");

  expect(status.getAttribute("aria-live")).toBe("polite");
  expect(status.textContent).toMatch(
    /^checkout, command, 1 of \d+\. Tab or Enter inserts it, Escape closes\.$/u
  );
});

test("when the word already is the selection, Enter is announced as running the command", async () => {
  const { status } = await promptWith("git checkout");

  expect(status.textContent).toMatch(
    /^checkout, command, 1 of \d+\. Tab inserts it, Enter runs the command, Escape closes\.$/u
  );
});

test("while typing is unechoed, Tab and Enter are announced as going to the shell", async () => {
  const { term, status } = await promptWith("git che");

  act(() => term.input("c", true));

  expect(status.textContent).toMatch(
    /^checkout, command, 1 of \d+\. Tab and Enter go to the shell, Escape closes\.$/u
  );
});
