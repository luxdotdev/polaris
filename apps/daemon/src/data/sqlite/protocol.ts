/** Replies from the `polaris data-sqlite` child to the Daemon. */
import { Schema } from "effect";

export const ChildFailure = Schema.Struct({
  message: Schema.String,
  code: Schema.optionalKey(Schema.String),
  fix: Schema.optionalKey(Schema.String),
  /** SQLite refused the statement's text, before it read a row. */
  beforeRows: Schema.optionalKey(Schema.Literal(true)),
});

export type ChildFailure = typeof ChildFailure.Type;
