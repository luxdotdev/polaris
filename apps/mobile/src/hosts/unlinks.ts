/**
 * Unlink from one Host as a user action (18-4), kept outside the Hosts screen and keyed by Host:
 * a second Unlink while one is on its way does nothing, and each Host's outcome is its own note.
 */
import { type ActionSnapshot, createActionStore } from "@polaris/view-state";
import { Data, Match, Option } from "effect";
import { useSyncExternalStore } from "react";
import { unlinkNote } from "./model.ts";

interface Unlinked {
  /** The Host's name, for its note. */
  readonly name: string;
  /** It didn't answer: it still trusts this iPhone and stays linked. */
  readonly stillTrusting: boolean;
}

interface UnlinkFailed {
  readonly name: string;
}

export type UnlinkSnapshot = ActionSnapshot<Unlinked, UnlinkFailed>;

/** No reason is kept: a Keychain or relay error is never shown or held past the note. */
const unlinks = createActionStore<Unlinked, UnlinkFailed>({ defect: () => ({ name: "" }) });

/** The Hosts unlinked from on this screen, so their notes can be read back. */
const asked = new Set<string>();

let version = 0;

unlinks.subscribe(() => {
  version += 1;
});

/** Unlinks this iPhone from `hostId` unless an unlink from it is on its way already. */
export const startUnlink = (
  hostId: string,
  name: string,
  unlinkHost: (hostId: string) => Promise<ReadonlyArray<unknown>>
) => {
  asked.add(hostId);

  return unlinks.run(hostId, async () => {
    try {
      const stillTrusting = await unlinkHost(hostId);

      return { ok: true, value: { name, stillTrusting: stillTrusting.length > 0 } };
    } catch {
      return { ok: false, error: { name } };
    }
  });
};

/** The Hosts screen closed: outcomes go; an unlink still on its way keeps its record. */
export const closeUnlinks = () => {
  unlinks.forgetSettled();

  for (const hostId of asked) if (unlinks.get(hostId).value !== "pending") asked.delete(hostId);
};

export type UnlinkView = Data.TaggedEnum<{
  Idle: Record<never, never>;
  Unlinking: Record<never, never>;
  Unlinked: Record<never, never>;
  StillTrusting: { readonly name: string };
  Failed: { readonly name: string };
}>;

export const UnlinkView = Data.taggedEnum<UnlinkView>();

/** One Host's unlink as the screen shows it, from its action alone. */
export const unlinkViewOf = ({ value, context }: UnlinkSnapshot): UnlinkView =>
  Match.value(value).pipe(
    Match.when("idle", () => UnlinkView.Idle()),
    Match.when("pending", () => UnlinkView.Unlinking()),
    Match.when("failed", () =>
      UnlinkView.Failed({ name: Option.getOrElse(context.error, () => ({ name: "" })).name })
    ),
    Match.when("done", () =>
      Option.match(context.value, {
        onNone: () => UnlinkView.Unlinked(),
        onSome: ({ name, stillTrusting }) =>
          stillTrusting ? UnlinkView.StillTrusting({ name }) : UnlinkView.Unlinked(),
      })
    ),
    Match.exhaustive
  );

/** What the note under the list says of one Host's unlink; null when nothing. */
export const noteOf = (view: UnlinkView): string | null =>
  UnlinkView.$match(view, {
    Idle: () => null,
    Unlinking: () => null,
    Unlinked: () => null,
    StillTrusting: ({ name }) => unlinkNote([name]),
    Failed: ({ name }) => `Couldn't unlink this iPhone from ${name || "this host"}. Try again.`,
  });

/** Whether an unlink from `hostId` is on its way. */
export const useUnlinking = (hostId: string | null) =>
  useSyncExternalStore(
    unlinks.subscribe,
    () => hostId !== null && unlinks.get(hostId).value === "pending"
  );

/** The notes of every Host unlinked from on this screen, in the order they were asked. */
export const useUnlinkNotes = (): ReadonlyArray<string> => {
  useSyncExternalStore(unlinks.subscribe, () => version);

  return [...asked].flatMap((hostId) => {
    const note = noteOf(unlinkViewOf(unlinks.get(hostId)));

    return note === null ? [] : [note];
  });
};

/** A test's teardown. */
export const clearUnlinks = () => {
  unlinks.clear();
  asked.clear();
};

export const unlinkOf = (hostId: string) => unlinks.get(hostId);
