import { expect, test } from "bun:test";
import { Command, CommandId } from "@polaris/protocol";
import { storeKey } from "../runtime/storeKey.ts";
import { sessionId } from "./daemon.testing.ts";
import { Handoff } from "./handoff.ts";
import { unsentStore } from "./unsentStore.ts";

const prompt = (text: string) =>
  Handoff.LostSend({
    text,
    attachments: [],
    command: Command.cases.SendTurn.make({ sessionId, prompt: text, attachments: [] }),
    commandId: CommandId.make(text),
  });

test("an unsent prompt doesn't replace or forget one from a colliding thread (V-532)", async () => {
  const mine = `host-23zx\u0000${sessionId}`;
  const theirs = `host-dpad\u0000${sessionId}`;
  const legacyKey = storeKey("polaris.thread.unsent", ...mine.split("\u0000"));
  const old = prompt("Mine");
  const kept = new Map([[legacyKey, JSON.stringify({ thread: mine, ...old })]]);

  const store = unsentStore(async () => ({
    getItemAsync: async (key) => kept.get(key) ?? null,
    setItemAsync: async (key, raw) => void kept.set(key, raw),
    deleteItemAsync: async (key) => void kept.delete(key),
  }));

  const other = prompt("Theirs");

  expect(await store.save(theirs, other)).toBe(true);
  expect(await Promise.all([store.load(mine), store.load(theirs)])).toEqual([old, other]);
  await store.forget(theirs, old.commandId);
  expect(await store.load(theirs)).toEqual(other);
  await store.forget(mine, old.commandId);
  expect(await Promise.all([store.load(mine), store.load(theirs)])).toEqual([null, other]);
});
