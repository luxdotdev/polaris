/**
 * Publishing a walkthrough under interleavings (09-10): open, Cancel and Publish pressed in
 * any order around a publish in flight, answered ok or refused.
 */
import "../../../../test/dom.testing.ts";
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import { installFakeBridge } from "../../../../test/bridge.testing.ts";
import { standInBridge } from "../../../bridge.ts";
import { type Done, type Poster, poster } from "./actions.ts";
import { clearPublishes, publishOf, stepPublish } from "./publish.ts";

const INPUT = {
  pull: { repo: { owner: "work-org", name: "app" }, number: 88 },
  pullId: "PR_1",
  body: "The walkthrough",
  head: "4f2c1a9e3b7d",
};

interface App {
  readonly held: Array<(done: Done) => void>;
  readonly real: Poster;
}

type Act =
  | { readonly op: "open" | "close" | "publish" }
  | { readonly op: "answer"; readonly ok: boolean };

interface Snap {
  readonly held: number;
  readonly phase: string;
  readonly error: string | null;
}

const flush = async () => {
  for (let i = 0; i < 3; i++) await new Promise((resolve) => setTimeout(resolve, 0));
};

const flows = host<App, Act, null, Snap>({
  async open() {
    clearPublishes();
    installFakeBridge().refuse("github.pull.detail", { code: "Unavailable", message: "offline" });
    const app: App = { held: [], real: poster.current };

    poster.current = {
      command: () => Promise.resolve({ ok: true }),
      publish: () => new Promise<Done>((resolve) => app.held.push(resolve)),
      comment: () => Promise.resolve({ ok: true }),
    };

    return app;
  },
  async act(app, a) {
    if (a.op === "answer")
      app.held.shift()?.(a.ok ? { ok: true } : { ok: false, message: "refused" });
    else stepPublish(INPUT, { type: a.op });

    await flush();

    return null;
  },
  observe(app) {
    const flow = publishOf(INPUT.pull);

    return { held: app.held.length, phase: flow.value, error: flow.context.error };
  },
  async close(app) {
    for (const answer of app.held.splice(0)) answer({ ok: true });
    await flush();
    poster.current = app.real;
    standInBridge(null);
    clearPublishes();
  },
});

export default test<Act, null, { flows: typeof flows }>({
  id: "publish-description",
  maxSteps: 12,
  hosts: { flows },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "open" }, 2),
      choice<Act>({ op: "close" }, 2),
      choice<Act>({ op: "publish" }, 2),
    ];

    if (w.snapshots.flows.held > 0)
      out.push(
        choice<Act>({ op: "answer", ok: true }, 2),
        choice<Act>({ op: "answer", ok: false }, 2)
      );

    return out;
  },
  act(w, a) {
    w.hosts.flows.send(a);
  },
  check(w) {
    const s = w.snapshots.flows;

    expect(s.held > 1, "one-publish-at-a-time").toEqual(false);
    // The confirm stays open exactly while a publish is out: Cancel can't hide one.
    expect(s.phase === "publishing", "publishing-exactly-while-a-publish-is-out").toEqual(
      s.held === 1
    );
    expect(s.error !== null && s.phase !== "confirming", "an-error-only-in-the-confirm").toEqual(
      false
    );
  },
});
