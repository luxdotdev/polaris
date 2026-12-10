import type { Fetcher } from "./http";
import { Schema } from "effect";
import type { Dataset } from "./store";

export type Ingest = (
  dataset: Dataset,
  row: Schema.Json
) => Promise<"confirmed" | "refused" | "unknown">;

const ingestResult = Schema.decodeUnknownSync(
  Schema.Struct({ ingested: Schema.Int, failed: Schema.Int })
);

const refusedStatuses = new Set([400, 401, 403, 404, 429, 430]);

export function axiomIngest(
  token: string,
  region: "us-east-1" | "eu-central-1",
  fetcher: Fetcher = fetch
): Ingest {
  return async (dataset, row) => {
    if (!token) return "refused";

    try {
      const endpoint = `https://${region}.aws.edge.axiom.co/v1/ingest/${dataset}?timestamp-field=hour`;

      const response = await fetcher(endpoint, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(row),
        cache: "no-store",
        redirect: "error",
        signal: AbortSignal.timeout(5_000),
      });

      if (refusedStatuses.has(response.status)) return "refused";

      if (!response.ok) return "unknown";
      const { failed, ingested } = ingestResult(await response.json());

      if (ingested === 1 && failed === 0) return "confirmed";

      return ingested === 0 && failed === 1 ? "refused" : "unknown";
    } catch {
      return "unknown";
    }
  };
}
