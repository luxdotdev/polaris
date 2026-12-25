/**
 * A fork's first prompt whose answer was lost (ENG-1798), kept on this phone until its Turn shows, so
 * an app restart can't lose it. The command id is kept too: the Host may hold it, and only that id
 * sends it again without running it twice.
 */
import { Attachment, Command, CommandId } from "@polaris/protocol";
import type { Data } from "effect";
import { Option, Schema } from "effect";
import { storeKey } from "../runtime/storeKey.ts";
import { Handoff } from "./handoff.ts";

export type LostSend = Data.TaggedEnum.Value<Handoff, "LostSend">;

export interface UnsentStore {
  /** The prompt kept for this thread; null without one, or when it can't be read. */
  readonly load: (key: string) => Promise<LostSend | null>;
  /** Resolves whether it was written. */
  readonly save: (key: string, sent: LostSend) => Promise<boolean>;
  /** Forgets this thread's prompt, unless another was kept since. */
  readonly forget: (key: string, commandId: CommandId) => Promise<void>;
}

/** The few Keychain calls the store makes. */
export interface TextStore {
  readonly getItemAsync: (key: string) => Promise<string | null>;
  readonly setItemAsync: (key: string, text: string) => Promise<void>;
  readonly deleteItemAsync: (key: string) => Promise<void>;
}

const Kept = Schema.Struct({
  /** The whole thread key: the store's own is a hash. */
  thread: Schema.String,
  text: Schema.String,
  attachments: Schema.Array(Attachment),
  command: Command,
  commandId: CommandId,
});

/** A thread key is its Host and session, hashed apart. */
const textKey = (key: string) => storeKey("polaris.thread.unsent", ...key.split("\u0000"));

const Bucket = Schema.fromJsonString(Schema.Array(Kept));

const decode = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Union([Schema.Array(Kept), Kept]))
);

const encode = Schema.encodeSync(Bucket);

const read = async (store: TextStore, key: string) => {
  const kept = Option.getOrNull(decode(await store.getItemAsync(textKey(key))));

  if (kept === null) return [];

  return "thread" in kept ? [kept] : kept;
};

/** `text` answers the phone's store, asked on each call; calls run one at a time, in order. */
export const unsentStore = (text: () => Promise<TextStore>): UnsentStore => {
  let last: Promise<unknown> = Promise.resolve();

  const inTurn = <A>(run: (store: TextStore) => Promise<A>, failed: A): Promise<A> => {
    const next = last.then(async () => run(await text())).catch(() => failed);

    last = next;

    return next;
  };

  return {
    load: (key) =>
      inTurn(async (store) => {
        const kept = (await read(store, key)).find(({ thread }) => thread === key);

        if (kept === undefined) return null;
        const { thread: _, ...sent } = kept;

        return Handoff.LostSend(sent);
      }, null),
    save: (key, { text: prompt, attachments, command, commandId }) =>
      inTurn(async (store) => {
        const others = (await read(store, key)).filter(({ thread }) => thread !== key);
        const kept = { thread: key, text: prompt, attachments, command, commandId };
        await store.setItemAsync(textKey(key), encode([...others, kept]));

        return true;
      }, false),
    forget: (key, commandId) =>
      inTurn(async (store) => {
        const records = await read(store, key);

        const kept = records.filter(
          (record) => record.thread !== key || record.commandId !== commandId
        );

        if (kept.length === records.length) return;

        if (kept.length > 0) await store.setItemAsync(textKey(key), encode(kept));
        else await store.deleteItemAsync(textKey(key));
      }, undefined),
  };
};

/** The phone's own store; loaded on first use, as its module needs the native app. */
export const secureUnsentStore = unsentStore(() => import("expo-secure-store"));
