/**
 * New-session drafts in the phone's store, whose keys are short hashes of ids the Host picks. Each
 * bucket keeps each draft with its whole place, even when the hashes match (V-532).
 */
import { Option, Schema } from "effect";
import { storeKey } from "../runtime/storeKey.ts";
import type { TextStore } from "../thread/unsentStore.ts";
import type { DraftStore } from "./draftWriter.ts";
import type { Target } from "./model.ts";

const PREFIX = "polaris.newSession.draft";

const Kept = Schema.Struct({
  hostId: Schema.String,
  workspaceId: Schema.String,
  text: Schema.String,
});

const Records = Schema.NonEmptyArray(Kept);

const Bucket = Schema.fromJsonString(Records);

const decode = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Union([Records, Kept])));

const encode = Schema.encodeSync(Bucket);

const textKey = ({ hostId, workspaceId }: Target) => storeKey(PREFIX, hostId, workspaceId);

const belongsTo = (target: Target, draft: typeof Kept.Type) =>
  draft.hostId === target.hostId && draft.workspaceId === target.workspaceId;

const read = (raw: string | null, target: Target) => {
  const kept = Option.getOrNull(decode(raw));

  // Earlier apps kept the text alone: the first place to read it keeps it with its ids.
  if (kept === null) return raw === null ? [] : [{ ...target, text: raw }];

  return "hostId" in kept ? [kept] : kept;
};

/** `text` answers the phone's store, asked on each call; calls run one at a time, in order. */
export const draftStore = (text: () => Promise<TextStore>): DraftStore => {
  let last: Promise<unknown> = Promise.resolve();

  const inTurn = <A>(run: (store: TextStore) => Promise<A>): Promise<A> => {
    const next = last.then(async () => run(await text()));

    last = next.catch(() => undefined);

    return next;
  };

  return {
    load: (target) =>
      inTurn(async (store) => {
        const key = textKey(target);
        const raw = await store.getItemAsync(key);
        const records = read(raw, target);
        const draft = records.find((record) => belongsTo(target, record));

        if (draft === undefined) return null;

        if (draft.text === raw)
          await store.setItemAsync(key, encode([draft])).catch(() => undefined);

        return draft.text;
      }),
    save: (target, draft) =>
      inTurn(async (store) => {
        const key = textKey(target);

        const records = read(await store.getItemAsync(key), target).filter(
          (record) => !belongsTo(target, record)
        );

        if (draft.trim() !== "") records.push({ ...target, text: draft });

        const [first, ...rest] = records;

        if (first === undefined) await store.deleteItemAsync(key);
        else await store.setItemAsync(key, encode([first, ...rest]));
      }),
  };
};
