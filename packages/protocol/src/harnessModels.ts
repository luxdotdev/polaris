/** What a Harness offers on this Host: its Models and what its driver can do (`harness.models`). */
import { Effect, Schema } from "effect";
import { Timestamp } from "./ids.ts";
import { HarnessKind } from "./harnesses.ts";
import { Model, ModelAccess, unknownModelAccess } from "./models.ts";

export class HarnessModels extends Schema.Class<HarnessModels>("HarnessModels")({
  harness: HarnessKind,
  /** As the Harness reports them, in its order. */
  models: Schema.Array(Model),
  /**
   * The Harness can change an Agent Session's Model between Turns (`SetModel`).
   * Otherwise a Client offers a Fork with the new Model instead.
   */
  switchesModel: Schema.Boolean,
  /** The Harness can move a running command into the background (`BackgroundCommand`). */
  backgroundsCommands: Schema.Boolean.pipe(Schema.withDecodingDefaultKey(Effect.succeed(false))),
  /** The Harness can stop one Subagent while its Turn goes on (`StopSubagent`). */
  stopsSubagents: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false))
  ),
  /** The Harness takes attachments in a steer (`Steer.attachments`); false from older Daemons. */
  steersAttachments: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false))
  ),
  /** The Harness takes the user's shell commands (`RunShellCommand`); false from older Daemons. */
  runsShellCommands: Schema.Boolean.pipe(
    Schema.withDecodingDefaultKey(Effect.succeed(false)),
    Schema.withConstructorDefault(Effect.succeed(false))
  ),
  /** The account's gated access (Daybreak, CVP); all unknown from older Daemons. */
  access: ModelAccess.pipe(
    Schema.withDecodingDefaultKey(Effect.sync(unknownModelAccess)),
    Schema.withConstructorDefault(Effect.sync(unknownModelAccess))
  ),
  /** When the Daemon last asked the Harness; the list is cached per Host. */
  fetchedAt: Timestamp,
}) {}
