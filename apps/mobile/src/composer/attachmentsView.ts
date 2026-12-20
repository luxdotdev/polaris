/**
 * What a composer's attachments show and carry, decided once from the place, the Host and the
 * chips (ADR 0145): `useAttachments` renders it, the enumeration in `attachmentsView.test.ts`
 * checks it.
 */
import type { Attachment, AttachmentId } from "@polaris/protocol";
import { Data } from "effect";
import {
  attachCaption,
  type AttachmentStore,
  type Chip,
  stagedIds,
  type Submission,
} from "./attach.ts";
import type { AttachInput } from "./controls.tsx";

export interface Attachments {
  /** Pass to the composer; null hides Attach. */
  readonly input: AttachInput | null;
  /** What Send or Start carries. */
  readonly ids: ReadonlyArray<AttachmentId>;
  /** Some are still on their way: Send and Start wait. */
  readonly staging: boolean;
  /** What one Send or Queue carries, so its success removes only those chips. */
  readonly submission: () => Submission;
  readonly clear: () => void;
  /** Puts files already staged back as chips. */
  readonly restore: (attachments: ReadonlyArray<Attachment>) => void;
}

export type AttachmentsView = Data.TaggedEnum<{
  /** No place to stage into yet, or a live Host that can't stage: no Attach, nothing carried. */
  Off: Record<never, never>;
  /** The Host is live and stages: Attach, and the chips ride with a Send or Queue. */
  Ready: Record<never, never>;
  /** The Host is away: its chips stay, with Attach beside them, and ride with a Send or Queue. */
  Away: Record<never, never>;
}>;

export const AttachmentsView = Data.taggedEnum<AttachmentsView>();

export interface AttachmentsInput {
  /** Whether there is a Host, Workspace and session to stage into. */
  readonly place: "none" | "set";
  readonly host: "live" | "away";
  /** The live Host has `attachments.stage`; unknown while away. */
  readonly stages: boolean;
}

export const attachmentsViewOf = ({ place, host, stages }: AttachmentsInput): AttachmentsView => {
  if (place === "none") return AttachmentsView.Off();

  if (host === "away") return AttachmentsView.Away();

  return stages ? AttachmentsView.Ready() : AttachmentsView.Off();
};

const NONE: ReadonlyArray<never> = [];

const NOTHING: Submission = { ids: NONE, attachments: NONE, done: () => undefined };

const off = (store: AttachmentStore | null): Attachments => ({
  input: null,
  ids: NONE,
  staging: false,
  submission: () => NOTHING,
  clear: () => store?.clear(),
  restore: (attachments) => store?.restore(attachments),
});

/** Chips shown, Attach where `withAttach`, and the staged ones carried by what is sent. */
const carrying = (
  store: AttachmentStore,
  chips: ReadonlyArray<Chip>,
  pick: () => void,
  withAttach: boolean
): Attachments => ({
  input: withAttach
    ? { chips, caption: attachCaption(chips), pick, add: store.add, remove: store.remove }
    : null,
  ids: stagedIds(chips),
  staging: chips.some((chip) => chip.status === "staging"),
  submission: store.submission,
  clear: store.clear,
  restore: store.restore,
});

/** The hook's result for `view`; `chips` is the store's current list. */
export const attachmentsOf = (
  view: AttachmentsView,
  store: AttachmentStore | null,
  chips: ReadonlyArray<Chip>,
  pick: () => void
): Attachments =>
  store === null
    ? off(null)
    : AttachmentsView.$match(view, {
        Off: () => off(store),
        Ready: () => carrying(store, chips, pick, true),
        Away: () => carrying(store, chips, pick, chips.length > 0),
      });
