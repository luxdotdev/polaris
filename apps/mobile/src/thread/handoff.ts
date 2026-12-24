/** What New session leaves a fork's thread when the fork was made but its prompt may not have gone. */
import type { Attachment, Command, CommandId } from "@polaris/protocol";
import { Data } from "effect";

export type Handoff = Data.TaggedEnum<{
  /** The Host may have the prompt: a failed send whose Send again reuses `commandId`. */
  LostSend: {
    readonly text: string;
    readonly attachments: ReadonlyArray<Attachment>;
    readonly command: Command;
    readonly commandId: CommandId;
  };
  /** The Host refused the prompt: said over the composer until the next edit. */
  Notice: { readonly text: string };
}>;

export const Handoff = Data.taggedEnum<Handoff>();
