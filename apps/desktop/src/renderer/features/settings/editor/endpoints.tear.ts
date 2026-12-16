/**
 * Tear model for a machine's own model server endpoints (12-12, ADR 0143): Add and Remove in one
 * round, replies held, then saved or refused. Each write is built from the saved list, as the form
 * builds it, and the store alone decides whether it goes out.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { endpointWrites, resetEndpointWrites, writeEndpoints } from "./endpoints.ts";

const MACHINE = "client";

interface Out {
  readonly base: ReadonlyArray<string>;
  readonly next: ReadonlyArray<string>;
  readonly release: (fail: boolean) => void;
  readonly done: Promise<unknown>;
}

interface App {
  /** What main has saved: the form's `endpoints` prop. */
  saved: ReadonlyArray<string>;
  readonly out: Out[];
  /** A write landed over a list other than the one it was built from. */
  overwrote: boolean;
  added: number;
  /** How the last write answered; none before one did. */
  last: "none" | "saved" | "refused";
}

type Act =
  | { readonly op: "add" }
  | { readonly op: "remove"; readonly at: number }
  | { readonly op: "release"; readonly index: number; readonly fail: boolean };

interface Snap {
  readonly out: number;
  readonly saved: number;
  readonly pending: boolean;
  readonly failed: boolean;
  readonly last: App["last"];
  readonly overwrote: boolean;
}

const submit = (app: App, next: ReadonlyArray<string>) => {
  const base = app.saved;
  // Only a write the store let out is held; a refused one never runs its task.
  const started: Array<(fail: boolean) => void> = [];

  const done = writeEndpoints(
    MACHINE,
    () =>
      new Promise<void>((resolve, reject) => {
        started.push((fail) => {
          if (fail) {
            app.last = "refused";
            reject(new Error("unwritable"));

            return;
          }

          if (app.saved !== base) app.overwrote = true;
          app.saved = next;
          app.last = "saved";
          resolve();
        });
      })
  );

  for (const release of started) app.out.push({ base, next, release, done });
};

const endpointsHost = host<App, Act, null, Snap>({
  open: () => {
    resetEndpointWrites();

    return {
      saved: ["http://127.0.0.1:8080"],
      out: [],
      overwrote: false,
      added: 0,
      last: "none",
    };
  },
  async act(app, a) {
    switch (a.op) {
      case "add":
        submit(app, [...app.saved, `http://127.0.0.1:${9000 + ++app.added}`]);
        break;
      case "remove":
        submit(
          app,
          app.saved.filter((_url, index) => index !== a.at)
        );
        break;
      case "release": {
        const [out] = app.out.splice(a.index, 1);

        out?.release(a.fail);
        await out?.done;
        break;
      }
    }

    return null;
  },
  observe: (app) => ({
    out: app.out.length,
    saved: app.saved.length,
    pending: endpointWrites.get(MACHINE).value === "pending",
    failed: endpointWrites.get(MACHINE).value === "failed",
    last: app.last,
    overwrote: app.overwrote,
  }),
  async close(app) {
    for (const out of app.out.splice(0)) {
      out.release(false);
      await out.done;
    }

    resetEndpointWrites();
  },
});

export default test<Act, Record<never, never>, { endpoints: typeof endpointsHost }>({
  id: "endpoint-writes",
  maxSteps: 14,
  concurrency: 2,
  hosts: { endpoints: endpointsHost },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    const s = w.snapshots.endpoints;
    const out: Choice<Act>[] = [choice<Act>({ op: "add" }, 3)];

    for (let at = 0; at < s.saved; at++) out.push(choice<Act>({ op: "remove", at }, 2));

    for (let index = 0; index < s.out; index++) {
      out.push(choice<Act>({ op: "release", index, fail: false }, 4));
      out.push(choice<Act>({ op: "release", index, fail: true }, 1));
    }

    return out;
  },
  act(w, a) {
    w.hosts.endpoints.send(a);
  },
  check(w) {
    const s = w.snapshots.endpoints;

    expect(s.out <= 1, "one-write-out").toEqual(true);
    expect(s.pending, "pending-exactly-while-out").toEqual(s.out === 1);
    expect(s.overwrote, "never-over-a-newer-list").toEqual(false);
    // A refused write shows as failed until the next one goes out, then never again.
    expect(s.failed, "failed-exactly-after-a-refusal").toEqual(s.out === 0 && s.last === "refused");
  },
});
