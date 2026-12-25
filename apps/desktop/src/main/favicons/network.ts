/**
 * One HTTPS GET to a public site for its favicon (ADR 0169): DNS is asked once, every answer must
 * be a public address, and the socket connects to exactly those. Node's stack rather than
 * `net.fetch`, which can't pin an address (ADR 0053); it holds no cookies or credentials.
 */
import type { LookupAddress } from "node:dns";
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { distrustingServerIdentity } from "../tls/distrust.ts";
import { isPublicAddress, publicSiteUrl } from "./address.ts";

export interface SiteNetworkOptions {
  readonly resolve: (hostname: string) => Promise<ReadonlyArray<LookupAddress>>;
  /** False when the system sends this address through a proxy, which would do its own DNS. */
  readonly direct: (url: string) => Promise<boolean>;
  /** Tests and screenshots: a server on this machine that stands in for every public address. */
  readonly standIn?: { readonly port: number; readonly ca: string } | undefined;
}

export interface SiteReply {
  readonly url: URL;
  readonly bytes: Uint8Array;
}

export interface GetOptions {
  readonly accept: string;
  readonly maxBytes: number;
  /** Past `maxBytes`: keep what came (a page's head), or refuse the reply (an image). */
  readonly past: "keep" | "refuse";
}

/** A site's answer: its bytes, or null when it answered without what was asked for. */
export type SiteGet = (
  url: URL,
  options: GetOptions,
  signal: AbortSignal
) => Promise<SiteReply | null>;

export const systemResolve: SiteNetworkOptions["resolve"] = (hostname) =>
  lookup(hostname, { all: true });

/** The site couldn't be asked: no DNS, no route, a proxy, a refused address, a timeout, or an error of its own. */
export class Unreachable extends Error {}

const MAX_REDIRECTS = 3;

const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

interface Reply {
  readonly status: number;
  readonly location: string | null;
  readonly bytes: Uint8Array | null;
}

const addressesOf = async (url: URL, options: SiteNetworkOptions) => {
  const addresses = await options.resolve(url.hostname);

  if (addresses.length === 0 || !addresses.every(({ address }) => isPublicAddress(address)))
    throw new Unreachable(`${url.hostname} isn't a public site`);

  return addresses;
};

const ask = (
  url: URL,
  addresses: ReadonlyArray<LookupAddress>,
  { accept, maxBytes, past }: GetOptions,
  standIn: SiteNetworkOptions["standIn"],
  signal: AbortSignal
) =>
  new Promise<Reply>((resolve, reject) => {
    const pinned =
      standIn === undefined ? addresses : [{ address: "127.0.0.1", family: 4 } as const];

    const sent = request(
      {
        host: url.hostname,
        servername: url.hostname,
        port: standIn?.port ?? 443,
        path: url.pathname + url.search,
        method: "GET",
        agent: false,
        signal,
        checkServerIdentity: distrustingServerIdentity,
        ca: standIn?.ca,
        headers: { Host: url.host, Accept: accept, "User-Agent": "Mozilla/5.0" },
        lookup: (_hostname, lookupOptions, callback) => {
          const [first] = pinned;

          if (lookupOptions.all === true) callback(null, [...pinned]);
          else callback(null, first?.address ?? "", first?.family ?? 4);
        },
      },
      (response) => {
        const status = response.statusCode ?? 0;
        const location = response.headers.location ?? null;
        const chunks: Array<Uint8Array> = [];
        let size = 0;

        const finish = (bytes: Uint8Array | null) => {
          resolve({ status, location, bytes });
          response.destroy();
        };

        if (status !== 200) return finish(null);
        response.on("data", (chunk: Uint8Array) => {
          size += chunk.length;
          chunks.push(chunk);

          if (size <= maxBytes) return;
          finish(past === "keep" ? Buffer.concat(chunks).subarray(0, maxBytes) : null);
        });
        response.on("end", () => finish(Buffer.concat(chunks)));
        response.on("error", reject);
        response.on("aborted", () => reject(new Unreachable("the reply was cut short")));
      }
    );

    sent.on("error", reject);
    sent.end();
  });

/** Rejects once `signal` aborts, for the steps (DNS, the proxy lookup) that don't take one. */
const until = async <A>(work: Promise<A>, signal: AbortSignal): Promise<A> => {
  signal.throwIfAborted();
  const aborted = Promise.withResolvers<never>();
  const abort = () => aborted.reject(new Unreachable("timed out"));

  signal.addEventListener("abort", abort, { once: true });

  try {
    return await Promise.race([work, aborted.promise]);
  } finally {
    signal.removeEventListener("abort", abort);
  }
};

/** Follows a few redirects, each checked, resolved and pinned as the first address was. */
export const siteGet =
  (network: SiteNetworkOptions): SiteGet =>
  async (start, options, signal) => {
    let url = start;

    for (let hops = 0; hops <= MAX_REDIRECTS; hops++) {
      if (!(await until(network.direct(url.href), signal))) throw new Unreachable("behind a proxy");
      const addresses = await until(addressesOf(url, network), signal);
      const reply = await until(ask(url, addresses, options, network.standIn, signal), signal);

      if (reply.status === 429 || reply.status >= 500) throw new Unreachable("not answering now");

      if (!REDIRECTS.has(reply.status))
        return reply.bytes === null ? null : { url, bytes: reply.bytes };
      const next = reply.location === null ? null : publicSiteUrl(reply.location, url.href);

      if (next === null) return null;
      url = next;
    }

    return null;
  };
