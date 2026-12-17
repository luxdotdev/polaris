/** Deliver status replies in any order across Host visits, retries and browser row replacement. */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Result } from "../../../../shared/api.ts";
import type { WebAppAccessView } from "../../../../shared/webAppAccessContract.ts";
import { createStatusReads } from "./status.ts";

type Act =
  | { readonly op: "read" | "leave"; readonly key: string }
  | { readonly op: "clear" }
  | { readonly op: "answer"; readonly index: number };

interface Pending {
  readonly key: string;
  readonly resolve: (reply: Result<WebAppAccessView>) => void;
  superseded: boolean;
}

interface App {
  readonly reads: ReturnType<typeof createStatusReads>;
  readonly pending: Pending[];
  delivered: number;
  expected: number;
}

const view = host<App, Act, null, { pending: number; delivered: number; expected: number }>({
  open() {
    const pending: Pending[] = [];

    const reads = createStatusReads(
      (key) => new Promise((resolve) => pending.push({ key, resolve, superseded: false }))
    );

    return { reads, pending, delivered: 0, expected: 0 };
  },
  async act(app, action) {
    if (action.op === "answer") {
      const [request] = app.pending.splice(action.index, 1);

      if (request === undefined) throw new Error("no pending request");

      if (!request.superseded) app.expected++;
      request.resolve({ ok: false, error: { code: "Failed", message: "away" } });
      await Promise.resolve();
    } else {
      for (const request of app.pending)
        if (action.op === "clear" || request.key === action.key) request.superseded = true;

      if (action.op === "clear") app.reads.clear();
      else if (action.op === "leave") app.reads.leave(action.key);
      else
        app.reads.read(action.key, () => {
          app.delivered++;
        });
    }

    return null;
  },
  observe: (app) => ({
    pending: app.pending.length,
    delivered: app.delivered,
    expected: app.expected,
  }),
  close: (app) => app.reads.clear(),
});

export default test<Act, Record<string, never>, { view: typeof view }>({
  id: "web-app-access-status",
  maxSteps: 18,
  hosts: { view },
  state: () => ({}),
  choices(w): Choice<Act>[] {
    return [
      ...["studio", "build"].flatMap((key) => [
        choice<Act>({ op: "read", key }, 4),
        choice<Act>({ op: "leave", key }, 1),
      ]),
      choice<Act>({ op: "clear" }, 1),
      ...Array.from({ length: w.snapshots.view.pending }, (_, index) =>
        choice<Act>({ op: "answer", index }, 3)
      ),
    ];
  },
  act(w, action) {
    w.hosts.view.send(action);
  },
  check(w) {
    const { delivered, expected } = w.snapshots.view;
    expect(delivered, "only-the-current-reply-for-each-host-lands").toEqual(expected);
  },
});
