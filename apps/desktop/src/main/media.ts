import { randomUUID } from "node:crypto";

export const MEDIA_SCHEME = "polaris-media";

const CHUNK = 1024 * 1024;

export interface MediaFile {
  readonly size: number;
  readonly mimeType: string;
  readonly read: (offset: number, length: number, signal: AbortSignal) => Promise<Uint8Array>;
}

/** A single byte range, inclusive, clamped to EOF; multipart ranges are refused. */
export const mediaRange = (value: string | null, size: number) => {
  if (value === null) return { start: 0, end: size - 1, partial: false };
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);

  if (match === null || size === 0) return null;
  const first = match[1] ?? "";
  const last = match[2] ?? "";

  if (first === "" && last === "") return null;
  const a = Number(first);
  const b = Number(last);

  if (!Number.isSafeInteger(a) || !Number.isSafeInteger(b)) return null;
  const start = first === "" ? Math.max(0, size - b) : a;
  const end = first === "" || last === "" ? size - 1 : Math.min(b, size - 1);

  return start > end || start >= size ? null : { start, end, partial: true };
};

interface Lease {
  readonly owner: number;
  readonly file: MediaFile;
  readonly abort: AbortController;
}

/** URLs carry only capabilities; closing a tab or its renderer aborts every outstanding stream. */
export class MediaTokens {
  private readonly leases = new Map<string, Lease>();

  open(owner: number, file: MediaFile): string {
    const token = randomUUID();
    this.leases.set(token, { owner, file, abort: new AbortController() });

    return `${MEDIA_SCHEME}://file/${token}`;
  }

  revoke(owner: number, url: string): void {
    const token = this.token(url);
    const lease = this.leases.get(token);

    if (lease?.owner !== owner) return;
    this.leases.delete(token);
    lease.abort.abort();
  }

  retire(owner: number): void {
    for (const [token, lease] of this.leases)
      if (lease.owner === owner) this.revoke(owner, `${MEDIA_SCHEME}://file/${token}`);
  }

  dispose(): void {
    for (const lease of this.leases.values()) lease.abort.abort();
    this.leases.clear();
  }

  private token(url: string): string {
    const parsed = URL.parse(url);

    return parsed?.protocol === `${MEDIA_SCHEME}:` &&
      parsed.host === "file" &&
      !parsed.search &&
      !parsed.hash
      ? parsed.pathname.slice(1)
      : "";
  }

  respond(request: Request): Response {
    const lease = this.leases.get(this.token(request.url));

    if (lease === undefined) return new Response(null, { status: 404 });

    if (request.method !== "GET" && request.method !== "HEAD")
      return new Response(null, { status: 405, headers: { Allow: "GET, HEAD" } });
    const { file } = lease;
    const range = mediaRange(request.headers.get("Range"), file.size);

    if (range === null)
      return new Response(null, {
        status: 416,
        headers: { "Content-Range": `bytes */${file.size}` },
      });

    const headers = new Headers({
      "Content-Type": file.mimeType,
      "Content-Length": String(range.end - range.start + 1),
      "Accept-Ranges": "bytes",
      "Cache-Control": "no-store",
      "X-Content-Type-Options": "nosniff",
    });

    if (range.partial)
      headers.set("Content-Range", `bytes ${range.start}-${range.end}/${file.size}`);
    let offset = range.start;
    const abort = new AbortController();
    const signal = AbortSignal.any([abort.signal, lease.abort.signal, request.signal]);

    const body =
      request.method === "HEAD"
        ? null
        : new ReadableStream<Uint8Array>(
            {
              async pull(controller) {
                try {
                  signal.throwIfAborted();

                  if (offset > range.end) {
                    controller.close();

                    return;
                  }

                  const length = Math.min(CHUNK, range.end - offset + 1);
                  const bytes = await file.read(offset, length, signal);
                  signal.throwIfAborted();

                  if (bytes.length === 0 || bytes.length > length)
                    throw new Error("Media changed while reading");
                  offset += bytes.length;
                  controller.enqueue(bytes);
                } catch (error) {
                  controller.error(error);
                }
              },
              cancel() {
                abort.abort();
              },
            },
            { highWaterMark: 0 }
          );

    return new Response(body, { status: range.partial ? 206 : 200, headers });
  }
}
