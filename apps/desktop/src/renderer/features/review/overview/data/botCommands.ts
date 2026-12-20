/**
 * Each review bot's command flow (08-13), kept outside the menu by pull request and bot, so a
 * post in flight outlives the menu and a second choice can't post again before it answers.
 */
import { createMachineStore } from "@polaris/view-state";
import { PixelFailedIcon, showToast } from "@polaris/ui";
import { createElement, useSyncExternalStore } from "react";
import type { OpenPull } from "../../../../../shared/api.ts";
import {
  type BotCommandEvent,
  botCommandMachine,
  type BotCommandSnapshot,
} from "../model/botCommand.ts";
import { confirmBot, postBotCommand } from "./actions.ts";

type PullRef = Pick<OpenPull, "repo" | "number">;

export interface BotAt {
  readonly pull: PullRef;
  readonly bot: string;
}

const flows = createMachineStore(botCommandMachine);

const keyOf = ({ pull, bot }: BotAt) =>
  `${pull.repo.host ?? ""}/${pull.repo.owner}/${pull.repo.name}#${pull.number}/${bot}`;

export const botCommandOf = (at: BotAt): BotCommandSnapshot => flows.get(keyOf(at));

export const useBotCommand = (at: BotAt): BotCommandSnapshot => {
  const key = keyOf(at);

  return useSyncExternalStore(flows.subscribe, () => flows.get(key));
};

const post = async (at: BotAt, key: string) => {
  const { command, text } = flows.get(key).context;

  if (command === null) return;
  const note = command.command === "memory" ? text.trim() : null;
  const done = await postBotCommand(at.pull, at.bot, command.command, note);

  stepBotCommand(at, done.ok ? { type: "succeed" } : { type: "fail", message: done.message });
};

/** Steps the bot's flow and runs what it emitted (the post, the confirmation, a failure's toast). */
export const stepBotCommand = (at: BotAt, event: BotCommandEvent) => {
  const key = keyOf(at);
  const { handled, emitted } = flows.step(key, event);

  for (const effect of emitted) {
    if (effect.type === "post") void post(at, key);

    if (effect.type === "posted") confirmBot(at.bot);

    // The machine emits `failed` only on a `fail`, this event, so its message is the event's.
    if (effect.type === "failed" && event.type === "fail")
      showToast({
        source: "starlight",
        icon: createElement(PixelFailedIcon, { size: 16 }),
        title: `Couldn’t post to ${at.bot}`,
        message: event.message,
      });
  }

  return handled;
};

/** A test's teardown. */
export const clearBotCommands = () => flows.clear();
