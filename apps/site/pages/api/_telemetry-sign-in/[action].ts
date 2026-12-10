import type { NextApiRequest, NextApiResponse } from "next";
import { defaultSignInDeps, finishSignIn, startSignIn } from "../../../lib/telemetry/adminSignIn";

export const config = { api: { bodyParser: false } };

function requestOf(req: NextApiRequest) {
  const headers = new Headers();

  for (const [key, value] of Object.entries(req.headers)) {
    for (const part of [value].flat()) {
      if (part !== undefined) headers.append(key, part);
    }
  }

  const url = new URL("https://polaris.lux.dev/telemetry/sign-in/callback");

  for (const key of ["code", "state", "next"]) {
    for (const part of [req.query[key]].flat()) {
      if (part !== undefined) url.searchParams.append(key, part);
    }
  }

  return new Request(url, { method: req.method ?? "GET", headers });
}

function runSignIn(req: NextApiRequest) {
  const action = req.query.action;
  const address = req.socket.remoteAddress;

  if (action === "start" && req.method === "POST") {
    return startSignIn(requestOf(req), address, defaultSignInDeps());
  }

  if (action === "callback" && req.method === "GET") {
    return finishSignIn(requestOf(req), address, defaultSignInDeps());
  }

  return new Response(null, { status: 404, headers: { "cache-control": "private, no-store" } });
}

/** Next rewrites here so the limiter can read IncomingMessage's socket, not a forwarded header. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  const result = await runSignIn(req);

  for (const [key, value] of result.headers) {
    if (key !== "set-cookie") res.setHeader(key, value);
  }

  const cookies = result.headers.getSetCookie();

  if (cookies.length > 0) res.setHeader("set-cookie", cookies);
  res.status(result.status).send(result.body === null ? undefined : await result.text());
}
