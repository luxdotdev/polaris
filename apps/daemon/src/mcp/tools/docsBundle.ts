import "./docsAssets.d.ts";
/** Imported only on the first docs call; Bun embeds the text in compiled builds. */
import { loadBundle } from "@polaris/docs";
import { Schema } from "effect";
import bundledText from "../../../../../packages/docs/dist/docs-bundle.json" with { type: "text" };

export const bundle = loadBundle(Schema.decodeUnknownSync(Schema.String)(bundledText));
