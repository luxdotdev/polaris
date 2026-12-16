/**
 * What the Review's centre pane shows: before the diff is ready (09-4), and once it is, the
 * diff or what stands in for it (a Schema Diff, Route timings, a message; 09-3).
 */
import { Data } from "effect";

export type Before = Data.TaggedEnum<{
  /** The diff is being read. */
  Reading: Record<never, never>;
  /** Nothing to read yet: the Agent Session's Snapshot hasn't arrived. */
  NoSource: Record<never, never>;
  /** The parent's sentence: waiting on a checkout, no Turns yet, a Host away. */
  Placeholder: Record<never, never>;
  Failed: { readonly message: string };
  Ready: Record<never, never>;
}>;

export const Before = Data.taggedEnum<Before>();

export interface BeforeInput {
  readonly diff: "idle" | "loading" | "failed" | "ready";
  readonly placeholder: boolean;
  readonly failure: string;
}

/** A read failure is never hidden; the parent's sentence wins over the diff's own empty state. */
export const beforeOf = ({ diff, placeholder, failure }: BeforeInput): Before => {
  if (diff === "failed") return Before.Failed({ message: failure });

  if (placeholder) return Before.Placeholder();

  if (diff === "ready") return Before.Ready();

  return diff === "loading" ? Before.Reading() : Before.NoSource();
};

export type Centre = Data.TaggedEnum<{
  Diff: Record<never, never>;
  /** The diff's own message: no changes, pick a file, still reading. */
  Message: Record<never, never>;
  Schema: Record<never, never>;
  /** The Schema Diff stays open while the new pick's answer is read. */
  SchemaReading: Record<never, never>;
  SchemaFailed: Record<never, never>;
  Timings: Record<never, never>;
}>;

export const Centre = Data.taggedEnum<Centre>();

export interface CentreInput {
  readonly pane: "diff" | "message";
  /** The Schema Diff the pane was opened on: `absent` when the answer no longer has it. */
  readonly schema: "closed" | "shown" | "reading" | "failed" | "absent";
  /** Route timings: `absent` when open with no rows to show. */
  readonly timings: "closed" | "shown" | "absent";
}

export const centreOf = ({ pane, schema, timings }: CentreInput): Centre => {
  if (schema === "shown") return Centre.Schema();

  if (schema === "reading") return Centre.SchemaReading();

  if (schema === "failed") return Centre.SchemaFailed();

  if (timings === "shown") return Centre.Timings();

  return pane === "diff" ? Centre.Diff() : Centre.Message();
};

/** An open flag with nothing to show is closed, so the pane never jumps back to it later. */
export const staleOf = ({ schema, timings }: CentreInput) => ({
  schema: schema === "absent",
  timings: timings === "absent",
});
