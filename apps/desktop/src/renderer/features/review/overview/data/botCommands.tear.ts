/**
 * A review bot's commands under interleavings (08-13): choices repeated before an answer,
 * confirms posted and cancelled mid-post, and each post answered ok or refused in any order.
 */
import "../../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { BOT_COMMANDS } from "../model/botSummary.ts";
import { type Done, type Poster, poster } from "./actions.ts";
import { type BotAt, botCommandOf, clearBotCommands, stepBotCommand } from "./botCommands.ts";
import { botMenuViewOf } from "../model/botCommand.ts";

const PULL = { repo: { owner: "work-org", name: "app" }, number: 88 };

interface App {
  readonly at: BotAt;
  /** The posts sent and not yet answered, in the order they were sent. */
  readonly held: Array<(done: Done) => void>;
  /** Posts sent in all. */
  sent: number;
  /** The bot was confirmed (a post landed). */
  confirmed: boolean;
  readonly real: Poster;
}

type Act =
  | { readonly op: "choose"; readonly command: number }
  | { readonly op: "menuClosed" }
  | { readonly op: "type" }
  | { readonly op: "post" }
  | { readonly op: "cancel" }
  | { readonly op: "answer"; readonly at: number; readonly ok: boolean };

interface Snap {
  readonly held: number;
  readonly posting: boolean;
  readonly confirmOpen: boolean;
}

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

let runs = 0;

const flows = host<App, Act, null, Snap>({
  async open() {
    clearBotCommands();
    installFakeBridge().refuse("github.pull.detail", { code: "Unavailable", message: "offline" });

    const app: App = {
      at: { pull: PULL, bot: `tear-bot-${++runs}` },
      held: [],
      sent: 0,
      confirmed: false,
      real: poster.current,
    };

    poster.current = {
      command: () =>
        new Promise<Done>((resolve) => {
          app.sent += 1;
          app.held.push(resolve);
        }),
      publish: () => Promise.resolve({ ok: true }),
      comment: () => Promise.resolve({ ok: true }),
    };

    return app;
  },
  async act(app, a) {
    const step = (event: Parameters<typeof stepBotCommand>[1]) => stepBotCommand(app.at, event);

    if (a.op === "answer") {
      const ok = a.ok;

      app.held.splice(a.at, 1)[0]?.(ok ? { ok } : { ok, message: "refused" });

      if (ok) app.confirmed = true;
    } else if (a.op === "choose") {
      const command = BOT_COMMANDS[a.command];

      if (command !== undefined) step({ type: "choose", command, confirmed: app.confirmed });
    } else if (a.op === "type") step({ type: "type", text: "Ask a DBA" });
    else step({ type: a.op });

    await flush();

    return null;
  },
  observe(app) {
    const view = botMenuViewOf(botCommandOf(app.at));

    return {
      held: app.held.length,
      posting: view.posting !== null,
      confirmOpen: view.confirm !== null,
    };
  },
  async close(app) {
    for (const answer of app.held.splice(0)) answer({ ok: true });
    await flush();
    poster.current = app.real;
    standInBridge(null);
    clearBotCommands();
  },
});

export default test<Act, null, { flows: typeof flows }>({
  id: "bot-commands",
  maxSteps: 14,
  hosts: { flows },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "choose", command: 0 }, 3),
      choice<Act>({ op: "choose", command: 2 }),
      choice<Act>({ op: "menuClosed" }, 2),
      choice<Act>({ op: "type" }),
      choice<Act>({ op: "post" }, 2),
      choice<Act>({ op: "cancel" }),
    ];

    for (let at = 0; at < w.snapshots.flows.held; at++) {
      out.push(choice<Act>({ op: "answer", at, ok: true }, 2));
      out.push(choice<Act>({ op: "answer", at, ok: false }, 2));
    }

    return out;
  },
  act(w, a) {
    w.hosts.flows.send(a);
  },
  check(w) {
    const s = w.snapshots.flows;

    expect(s.held > 1, "one-post-at-a-time").toEqual(false);
    // A post is shown as posting exactly while its answer is out.
    expect(s.posting, "posting-exactly-while-a-post-is-out").toEqual(s.held === 1);
  },
});
