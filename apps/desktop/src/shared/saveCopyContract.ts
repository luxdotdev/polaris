import { HostId } from "@polaris/protocol";
import { Schema } from "effect";

/** Source on the Host and the proposed local filename (including .zip for a folder). */
export const SaveCopyInput = Schema.Struct({
  hostId: HostId,
  path: Schema.String,
  kind: Schema.Literals(["file", "folder"]),
  suggestedName: Schema.String,
});

export type SaveCopyInput = typeof SaveCopyInput.Type;

/** Opaque transfer ID returned once the user chooses a destination. */
export const SaveCopyId = Schema.String;

export type SaveCopyId = typeof SaveCopyId.Type;

export const SaveCopyRequestInputs = {
  "files.saveCopy": SaveCopyInput,
  "files.cancelSaveCopy": Schema.Struct({ id: SaveCopyId }),
  "files.revealSaved": Schema.Struct({ localPath: Schema.String }),
};

/** Progress from main, in local output bytes. The total may be unknown for a streaming ZIP. */
export interface SaveCopyEvent {
  readonly id: SaveCopyId;
  readonly name: string;
  readonly hostLabel: string;
  readonly state: "saving" | "saved" | "failed" | "cancelled";
  readonly bytesDone: number;
  readonly bytesTotal: number | null;
  /** Local destination after a successful save. */
  readonly localPath?: string;
  /** Failure category for Retry; no raw filesystem errors cross the bridge. */
  readonly error?: "host-offline" | "read-failed" | "write-failed";
}
