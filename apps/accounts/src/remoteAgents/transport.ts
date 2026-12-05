import { isPublicRoutableHost } from "@better-auth/core/utils/host";
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import type { LookupFunction } from "node:net";

/** The most of a metadata document the server reads. */
export const METADATA_MAX_BYTES = 64 * 1024;

/** The longest one metadata fetch may take, across every address it tries. */
export const METADATA_DEADLINE_MS = 5000;

/** How `cimd()` fetches a client's metadata document (`fetchClientMetadataResource`). */
export type MetadataFetch = (
  input: Request | string | URL,
  init?: RequestInit
) => Promise<Response>;

/** One GET of `url` over a connection to `address` only, abandoned when `signal` aborts. */
export type PinnedGet = (
  url: URL,
  headers: Headers,
  address: LookupAddress,
  signal: AbortSignal
) => Promise<Response>;

export interface TransportDeps {
  readonly resolve: (hostname: string) => Promise<ReadonlyArray<LookupAddress>>;
  readonly get: PinnedGet;
  readonly deadlineMs?: number;
}

const headersOf = (incoming: Record<string, string | Array<string> | undefined>) => {
  const headers = new Headers();

  for (const [name, value] of Object.entries(incoming)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(", ") : value);
  }

  return headers;
};

/** A GET over TLS to `address`; the hostname stays the Host header, SNI and certificate name. */
const httpsGet: PinnedGet = (url, headers, address, signal) =>
  new Promise<Response>((resolve, reject) => {
    const pin: LookupFunction = (_hostname, options, callback) => {
      if (options.all === true) callback(null, [address]);
      else callback(null, address.address, address.family);
    };

    const outgoing = request(
      url,
      {
        agent: false,
        method: "GET",
        headers: { ...Object.fromEntries(headers.entries()), host: url.host },
        servername: url.hostname,
        lookup: pin,
      },
      (incoming) => {
        const chunks: Array<Buffer> = [];
        let size = 0;

        incoming.on("data", (chunk: Buffer) => {
          size += chunk.length;

          if (size > METADATA_MAX_BYTES) incoming.destroy(new Error("metadata document too large"));
          else chunks.push(chunk);
        });
        incoming.once("error", reject);
        incoming.once("end", () => {
          const status = incoming.statusCode ?? 502;
          const body = status === 204 || status === 304 ? null : Buffer.concat(chunks);
          resolve(new Response(body, { status, headers: headersOf(incoming.headers) }));
        });
      }
    );

    // The deadline covers the whole exchange, so a server trickling bytes can't hold it open.
    const abandon = () => outgoing.destroy(new Error("metadata fetch timed out or was cancelled"));

    if (signal.aborted) abandon();
    signal.addEventListener("abort", abandon, { once: true });
    outgoing.once("close", () => signal.removeEventListener("abort", abandon));
    outgoing.once("error", reject);
    outgoing.end();
  });

const SYSTEM: TransportDeps = {
  resolve: (hostname) => lookup(hostname, { all: true, verbatim: true }),
  get: httpsGet,
};

/**
 * `cimd()`'s fetch for Bun: resolves once, refuses the name unless every answer is public, then
 * tries each answer in turn, IPv4 first, on a pinned connection; redirects come back unfollowed.
 */
export const metadataTransport =
  (deps: TransportDeps = SYSTEM): MetadataFetch =>
  async (input, init) => {
    const asked =
      input instanceof Request ? new Request(input, init) : new Request(String(input), init);

    const url = new URL(asked.url);

    if (url.protocol !== "https:" || asked.method !== "GET")
      throw new TypeError("client metadata is fetched with GET over HTTPS only");

    const answers = await deps.resolve(url.hostname);

    if (answers.length === 0 || answers.some((answer) => !isPublicRoutableHost(answer.address)))
      throw new TypeError("metadata hostname must resolve only to public addresses");

    const failures: Array<Error> = [];
    const deadline = AbortSignal.timeout(deps.deadlineMs ?? METADATA_DEADLINE_MS);
    const signal = AbortSignal.any([asked.signal, deadline]);

    for (const answer of answers.toSorted((a, b) => a.family - b.family)) {
      if (signal.aborted) break;

      try {
        return await deps.get(url, asked.headers, answer, signal);
      } catch (error) {
        failures.push(error instanceof Error ? error : new Error(String(error)));
      }
    }

    throw new AggregateError(failures, "no address of the metadata host answered");
  };
