/**
 * Made-up sites for the favicon tests and screenshots: one HTTPS server on this machine that
 * answers for every name, under a certificate made for the run, and records what it was asked.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import type { IncomingHttpHeaders, IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

export interface Asked {
  /** The whole address asked for, by the Host header. */
  readonly url: string;
  readonly headers: IncomingHttpHeaders;
}

export interface Sites {
  readonly port: number;
  readonly caFile: string;
  readonly ca: string;
  readonly asked: ReadonlyArray<Asked>;
  readonly close: () => Promise<void>;
}

export const startSites = async (
  names: ReadonlyArray<string>,
  answer: (url: URL, response: ServerResponse) => void
): Promise<Sites> => {
  const dir = mkdtempSync(join(tmpdir(), "favicon-sites-"));
  const keyFile = join(dir, "key.pem");
  const caFile = join(dir, "cert.pem");
  const asked: Array<Asked> = [];

  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "2",
      "-subj",
      "/CN=sites.example",
      "-keyout",
      keyFile,
      "-out",
      caFile,
      "-addext",
      `subjectAltName=${names.map((name) => `DNS:${name}`).join(",")}`,
    ],
    { stdio: "ignore" }
  );

  const server = createServer(
    { key: readFileSync(keyFile), cert: readFileSync(caFile) },
    (request: IncomingMessage, response: ServerResponse) => {
      const url = `https://${request.headers.host ?? ""}${request.url ?? ""}`;

      asked.push({ url, headers: request.headers });
      answer(new URL(url), response);
    }
  );

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

  return {
    // SAFETY: a server listening on a TCP port has an AddressInfo.
    port: (server.address() as AddressInfo).port,
    caFile,
    ca: readFileSync(caFile, "utf8"),
    asked,
    close: async () => {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
      rmSync(dir, { recursive: true, force: true });
    },
  };
};
