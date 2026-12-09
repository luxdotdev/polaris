import { startSignIn } from "../../_lib/signIn";

export async function POST(): Promise<Response> {
  const started = await startSignIn(process.env, fetch);

  if (started === null) return Response.json({ error: "unavailable" }, { status: 502 });

  return Response.json(started, { headers: { "Cache-Control": "no-store" } });
}
