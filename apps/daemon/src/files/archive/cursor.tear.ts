import { choice, expect, host, test, type Choice } from "@anomaly/tear/mbt";
import { directoryCursor } from "./cursor.ts";

type Action = "pull" | "stop" | "stop-during-pull";

const names = Array.from({ length: 301 }, (_, i) => `file-${i}`);

const fixture = () => {
  let open = 0;
  let consumed = 0;

  const pull = directoryCursor(function* () {
    open++;

    try {
      for (const name of names) {
        consumed++;
        yield { name, link: false };
      }
    } finally {
      open--;
    }
  });

  return { pull, snapshot: () => ({ open, consumed }) };
};

type Fixture = ReturnType<typeof fixture>;

type Batch = { names: string[]; done: boolean };

const cursor = host<Fixture, Action, Batch, ReturnType<Fixture["snapshot"]>>({
  open: fixture,
  act: async (app, action) => {
    if (action === "stop") {
      await app.pull(null);

      return { names: [], done: true };
    }

    const next = app.pull("dir");

    if (action === "stop-during-pull") await app.pull(null);
    const reply = await next;

    if (reply === "closed" || "code" in reply) throw new Error("Missing directory batch");

    return { names: reply.children.map((child) => child.name), done: reply.done };
  },
  observe: (app) => app.snapshot(),
  close: async (app) => {
    await app.pull(null);
  },
});

interface State {
  position: number;
  delivered: number;
}

export default test<Action, State, { cursor: typeof cursor }>({
  id: "archive-directory-cursor",
  maxSteps: 12,
  hosts: { cursor },
  state: () => ({ position: 0, delivered: 0 }),
  choices(): Choice<Action>[] {
    return [choice<Action>("pull", 4), choice<Action>("stop"), choice<Action>("stop-during-pull")];
  },
  act(w, action) {
    w.hosts.cursor.send(action);
  },
  reply(w, sent, raw) {
    // SAFETY: the cursor host returns a Batch for each action.
    const batch = raw as Batch;
    const start = w.state.position;
    const end = start + batch.names.length;
    expect(batch.names.length <= 128, "bounded-batch").toEqual(true);
    expect(batch.names, "exactly-once-in-order").toEqual(names.slice(start, end));

    if (sent.action === "pull") {
      expect(batch.done, "complete-only-at-eof").toEqual(end === names.length);
      expect(end > start, "pull-advances").toEqual(true);
    }

    w.state.delivered += batch.names.length;
    w.state.position = batch.done || sent.action !== "pull" ? 0 : end;
  },
  check(w) {
    expect(w.snapshots.cursor.open, "close-on-stop-or-eof").toEqual(w.state.position ? 1 : 0);
    expect(w.snapshots.cursor.consumed, "no-read-ahead").toEqual(w.state.delivered);
  },
});
