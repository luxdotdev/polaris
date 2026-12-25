/**
 * A site's own icon for the sources pill (ADR 0169). Main asks the site and answers with a PNG it
 * encoded itself, as a data URL; the renderer's CSP allows no remote image.
 */
import { Schema } from "effect";

export const FaviconRequestInputs = {
  /** `host` is a page's hostname, from an agent's output: main decides whether it may be asked. */
  "favicon.get": Schema.Struct({
    host: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(253)),
  }),
} as const;

/** `dark` or `light`: drawn almost only in that tone, so it needs a plate on a ground like it. */
export const FaviconTone = Schema.Literals(["dark", "light", "mixed"]);

export type FaviconTone = typeof FaviconTone.Type;

export const Favicon = Schema.Struct({
  /** `data:image/png;base64,…`, at most 32px a side. */
  src: Schema.String.check(Schema.isStartingWith("data:image/png;base64,")),
  tone: FaviconTone,
});

export type Favicon = typeof Favicon.Type;

export interface FaviconRequestOutputs {
  /** Null when the site has no icon Polaris reads, can't be reached, or may not be asked. */
  readonly "favicon.get": Favicon | null;
}
