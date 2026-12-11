import "../../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { dismissToast, Toaster } from "@polaris/ui";
import { afterEach, beforeEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { clearBotCommands } from "../data/botCommands.ts";
import { confirmBot, type Done, type Poster, poster } from "../data/actions.ts";
import { BotMenu } from "./BotMenu.tsx";

const PULL = { repo: { owner: "work-org", name: "app" }, number: 88 };

interface Posted {
  readonly command: string;
  readonly text: string | null;
  readonly answer: (done: Done) => Promise<void>;
}

let posted: Array<Posted>;

const real = poster.current;

beforeEach(() => {
  installFakeBridge().refuse("github.pull.detail", { code: "Unavailable", message: "offline" });
  posted = [];

  const fake: Poster = {
    command: (_pull, _bot, command, text) =>
      new Promise<Done>((resolve) => {
        posted.push({
          command,
          text,
          answer: async (done) => {
            await act(async () => {
              resolve(done);
              await Promise.resolve();
            });
          },
        });
      }),
    publish: () => Promise.resolve({ ok: true }),
    comment: () => Promise.resolve({ ok: true }),
  };

  poster.current = fake;
});

afterEach(() => {
  cleanup();
  clearBotCommands();
  poster.current = real;
  standInBridge(null);

  // Sonner keeps toasts across files and numbers them from 1: none of ours may greet the next file.
  for (let id = 1; id <= 500; id++) dismissToast(id);
});

let bots = 0;

/** A bot name no other test confirmed: confirmations live for the whole run. */
const freshBot = () => `bot${++bots}`;

const show = (bot: string) =>
  render(<BotMenu bot={bot} pull={PULL} head="4f2c1a9e3b7d" viewer="ada" stale={false} />);

const openMenu = () =>
  act(() => {
    fireEvent.pointerDown(screen.getByTestId("bot-menu-trigger"), {
      button: 0,
      pointerType: "mouse",
    });
  });

/** Chooses from the menu, then waits out the menu's deferred close (its focus going back). */
const choose = async (command: "review" | "retry" | "memory") => {
  openMenu();
  act(() => {
    fireEvent.click(screen.getByTestId(`bot-command-${command}`));
  });
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
};

const confirmText = () => screen.queryByTestId("bot-confirm")?.textContent ?? null;

test("a confirmed bot's command posts once, however often it is chosen before the answer", async () => {
  const bot = freshBot();

  confirmBot(bot);
  show(bot);
  await choose("review");
  await choose("review");

  expect(posted.map((p) => p.command)).toEqual(["review"]);
});

test("while a command posts, the menu says so and offers no command", async () => {
  const bot = freshBot();

  confirmBot(bot);
  show(bot);
  await choose("review");
  openMenu();

  for (const command of ["review", "retry", "memory"])
    expect(screen.getByTestId(`bot-command-${command}`).getAttribute("data-disabled")).toBe("");
  expect(screen.getByTestId("bot-menu").textContent).toContain("Posting /review…");
});

test("a failed post's error never greets the next command's confirm", async () => {
  const bot = freshBot();

  show(bot);
  await choose("review");
  act(() => {
    fireEvent.click(screen.getByTestId("bot-confirm-post"));
  });
  await posted[0]?.answer({ ok: false, message: "GitHub refused the comment" });
  expect(confirmText()).toContain("GitHub refused the comment");

  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
  await choose("retry");

  expect(confirmText()).toContain("Post /retry?");
  expect(confirmText()).not.toContain("GitHub refused the comment");
});

test("a confirm dismissed mid-post stays closed when the post fails, and a toast says so", async () => {
  const bot = freshBot();

  render(<Toaster />);
  show(bot);
  await choose("review");
  act(() => {
    fireEvent.click(screen.getByTestId("bot-confirm-post"));
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
  await posted[0]?.answer({ ok: false, message: "GitHub refused the comment" });

  expect(confirmText()).toBeNull();
  expect(await screen.findByText(`Couldn’t post to ${bot}`)).not.toBeNull();
});

test("Teach's text goes when Teach is cancelled", async () => {
  const bot = freshBot();

  show(bot);
  await choose("memory");
  act(() => {
    fireEvent.change(screen.getByRole("textbox"), { target: { value: "Always ask a DBA" } });
  });
  act(() => {
    fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
  });
  await choose("memory");

  expect(screen.getByRole("textbox")).not.toBeNull();
  expect(screen.queryByDisplayValue("Always ask a DBA")).toBeNull();
});

test("a command whose post throws gives the menu back, instead of posting forever", async () => {
  const bot = freshBot();

  poster.current = {
    ...poster.current,
    command: () => Promise.reject(new Error("the bridge closed")),
  };
  confirmBot(bot);
  show(bot);
  await choose("review");
  await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
  openMenu();

  expect(screen.getByTestId("bot-command-review").getAttribute("data-disabled")).toBeNull();
  expect(screen.getByTestId("bot-menu").textContent).not.toContain("Posting /review…");
});
