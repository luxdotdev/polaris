/**
 * What a session of the shared checkout does in one step of a generated case, for the properties of
 * ADR 0153. Not used at runtime.
 */
import type { SharedCheckout, SharedSession } from "./testing.ts";

export const PATHS = ["a.md", "b.md", "c.md"] as const;

export const ACTS = ["nothing", "tool", "write", "move", "swap", "blind move", "remove"] as const;

export interface Act {
  readonly mine: (typeof ACTS)[number];
  readonly path: string;
  readonly to: string;
}

/** One session's line, added below the first one of a file, or as a new file. */
export const adding = (checkout: SharedCheckout, at: string, line: string) => {
  if (!checkout.has(at)) return line;
  const [first = "", ...rest] = checkout.read(at).split("\n");

  return `${first}\n${line}${rest.join("\n")}`;
};

export const toolAdds = async (session: SharedSession, at: string, line: string) => {
  const { checkout } = session;

  if (!checkout.has(at)) return session.create(at, line);
  const first = `${checkout.read(at).split("\n")[0]}\n`;

  return session.edit(at, { from: first, to: `${first}${line}` });
};

/** `session` does its part of a step, adding `line`; `others` write while its command runs. */
export const acts = async (
  session: SharedSession,
  { mine, path: at, to }: Act,
  line: string,
  others: (() => Promise<void>) | null
) => {
  const { checkout } = session;
  const move = () => (checkout.has(at) && at !== to ? checkout.move(at, to) : undefined);

  if (mine === "tool") return toolAdds(session, at, line);

  if (mine === "blind move") return session.blindCommand(move);

  if (mine === "nothing") return;

  await session.command(async () => {
    await others?.();

    if (mine === "remove" && checkout.has(at)) checkout.remove(at);

    if (mine === "move" || mine === "swap") move();

    if (mine === "write" || mine === "swap") checkout.write(at, adding(checkout, at, line));
  });
};

/** Whether others can write while the step's command runs. */
export const runsCommand = (mine: Act["mine"]) =>
  mine === "write" || mine === "move" || mine === "swap" || mine === "remove";
