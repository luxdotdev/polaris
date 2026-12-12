/**
 * What the Editor pane shows for the active file (05-10): one body under the tabs, the strip
 * above it, and the one decision strip, from the file's load status and the pane's state.
 */
import { Data } from "effect";
import type { BufferView } from "../runtime/store.ts";

export type LoadStatus = "none" | BufferView["status"]["kind"];

export type Body = Data.TaggedEnum<{
  /** Not text: the binary viewers replace the code area. */
  Binary: Record<never, never>;
  /** Opening, too large, gone or unreadable: the notice alone fills the area. */
  Notice: Record<never, never>;
  /** Your text against the disk's, for the file Compare was pressed on. */
  Compare: Record<never, never>;
  Markdown: Record<never, never>;
  Code: Record<never, never>;
}>;

export const Body = Data.taggedEnum<Body>();

export interface FileBodyInput {
  readonly status: LoadStatus;
  /** The tab shows the rendered Markdown preview. */
  readonly rendered: boolean;
  /** Compare is pressed for this file while it is in conflict (`useCompare`). */
  readonly comparing: boolean;
  /** An agent is editing this file. */
  readonly agent: boolean;
  /** The file has a banner (conflict, deleted, save failed…). */
  readonly banner: boolean;
}

export interface FileBody {
  readonly body: Body;
  /** The Working strip while an agent edits the file, in the preview too, so Stop stays in reach. */
  readonly strip: "agent" | "breadcrumbs";
  /** One decision strip at a time: the file's banner, else the Workspace's trust. */
  readonly decision: "banner" | "trust";
}

const bodyOf = ({ status, rendered, comparing }: FileBodyInput): Body => {
  if (status === "binary") return Body.Binary();

  if (status !== "ready") return Body.Notice();

  if (comparing) return Body.Compare();

  return rendered ? Body.Markdown() : Body.Code();
};

export const fileBodyOf = (input: FileBodyInput): FileBody => ({
  body: bodyOf(input),
  strip: input.agent ? "agent" : "breadcrumbs",
  decision: input.banner ? "banner" : "trust",
});
