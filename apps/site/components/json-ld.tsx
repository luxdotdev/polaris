import { type JsonLd as JsonLdData, jsonLdScript } from "../lib/agents";

/** A schema.org JSON-LD block, rendered into the server HTML. */
export function JsonLd({ data }: { readonly data: JsonLdData }) {
  return (
    <script
      type="application/ld+json"
      // oxlint-disable-next-line react/no-danger -- JSON must stay raw (a text child is HTML-escaped); jsonLdScript escapes `<`.
      dangerouslySetInnerHTML={{ __html: jsonLdScript(data) }}
    />
  );
}
