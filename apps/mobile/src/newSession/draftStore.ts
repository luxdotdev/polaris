/**
 * New-session drafts in the phone's store, whose keys are short hashes of ids the Host picks. Each
 * record keeps its whole place, so another Host's draft is never read as this one's (V-532).
 */
import { Option, Schema } from "effect";
import { storeKey } from "../runtime/storeKey.ts";
import type { TextStore } from "../thread/unsentStore.ts";
import type { DraftStore } from "./draftWriter.ts";
import type { Target } from "./model.ts";

const PREFIX = "polaris.newSession.draft";

const Kept = Schema.fromJsonString(
  Schema.Struct({ hostId: Schema.String, workspaceId: Schema.String, text: Schema.String })
);

const decode = Schema.decodeUnknownOption(Kept);

const encode = Schema.encodeSync(Kept);

const textKey = ({ hostId, workspaceId }: Target) => storeKey(PREFIX, hostId, workspaceId);

/** The draft in `raw` if it is `target`'s. */
const draftOf = (raw: string | null, target: Target): string | null => {
  const kept = Option.getOrNull(decode(raw));

  // Earlier apps kept the text alone: it is read as this place's, and kept with its ids from here on.
  if (kept === null) return raw;

  return kept.hostId === target.hostId && kept.workspaceId === target.workspaceId
    ? kept.text
    : null;
};

/** `text` answers the phone's store, asked on each call; calls run one at a time, in order. */
export const draftStore = (text: () => Promise<TextStore>): DraftStore => {
  let last: Promise<unknown> = Promise.resolve();

  const inTurn = <A>(run: (store: TextStore) => Promise<A>): Promise<A> => {
    const next = last.then(async () => run(await text()));

    last = next.catch(() => undefined);

    return next;
  };

  const write = (store: TextStore, { hostId, workspaceId }: Target, draft: string) =>
    store.setItemAsync(
      textKey({ hostId, workspaceId }),
      encode({ hostId, workspaceId, text: draft })
    );

  return {
    load: (target) =>
      inTurn(async (store) => {
        const raw = await store.getItemAsync(textKey(target));
        const draft = draftOf(raw, target);

        // A failed write leaves the old record as it was, to be read again.
        if (draft !== null && draft === raw)
          await write(store, target, draft).catch(() => undefined);

        return draft;
      }),
    save: (target, draft) =>
      inTurn(async (store) => {
        if (draft.trim() !== "") return write(store, target, draft);

        // Another place's draft under the same hash stays.
        if (draftOf(await store.getItemAsync(textKey(target)), target) !== null)
          await store.deleteItemAsync(textKey(target));
      }),
  };
};
