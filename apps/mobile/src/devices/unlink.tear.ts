import { assert, choice, type Choice, host, test } from "@anomaly/tear/mbt";
import { LinkedDeviceId } from "@polaris/protocol";
import { browserUnlinks, requestUnlink, unlinkKey } from "./unlink.ts";

// An id can recur on another Host. Two browsers on one Host must also act independently.
const targets = [
  ["a", "one"],
  ["b", "one"],
  ["a", "two"],
] as const;

type Act =
  | { readonly op: "unlink"; readonly index: number }
  | { readonly op: "reply"; readonly index: number; readonly ok: boolean }
  | { readonly op: "leave" };

interface Call {
  readonly index: number;
  readonly reply: (ok: boolean) => void;
}

interface App {
  readonly calls: Call[];
  readonly expected: string[];
}

interface Snap {
  readonly pending: number[];
  readonly expected: string[];
  readonly shown: string[];
}

const devices = host<App, Act, null, Snap>({
  open: () => ({ calls: [], expected: targets.map(() => "idle") }),
  act: async (app, action) => {
    if (action.op === "leave") {
      browserUnlinks.forgetSettled();

      for (const i of targets.keys()) if (app.expected[i] !== "pending") app.expected[i] = "idle";
    }

    if (action.op === "unlink") {
      const { index } = action;
      const target = targets[index];

      if (target === undefined) throw new Error("No browser");
      app.expected[index] = "pending";
      void requestUnlink(
        target[0],
        LinkedDeviceId.make(target[1]),
        () =>
          new Promise<void>((resolve, reject) => {
            app.calls.push({
              index,
              reply: (ok) => (ok ? resolve() : reject(new Error("refused"))),
            });
          })
      ).catch(() => undefined);
    }

    if (action.op === "reply") {
      const [call] = app.calls.splice(action.index, 1);

      if (call === undefined) throw new Error("No request");
      app.expected[call.index] = action.ok ? "done" : "failed";
      call.reply(action.ok);
    }

    await new Promise((resolve) => setTimeout(resolve, 0));

    return null;
  },
  observe: (app) => ({
    pending: app.calls.map((call) => call.index),
    expected: [...app.expected],
    shown: targets.map(
      ([hostId, id]) => browserUnlinks.get(unlinkKey(hostId, LinkedDeviceId.make(id))).value
    ),
  }),
  close: () => browserUnlinks.clear(),
});

export default test<Act, undefined, { devices: typeof devices }>({
  id: "mobile-browser-unlink",
  maxSteps: 12,
  hosts: { devices },
  choices(w): Choice<Act>[] {
    const choices = targets.map((_, index) => choice<Act>({ op: "unlink", index }));
    choices.push(choice<Act>({ op: "leave" }));

    for (const index of w.snapshots.devices.pending.keys())
      for (const ok of [true, false]) choices.push(choice<Act>({ op: "reply", index, ok }));

    return choices;
  },
  act(w, a) {
    w.hosts.devices.send(a);
  },
  check(w) {
    const { pending, shown, expected } = w.snapshots.devices;

    for (const index of targets.keys()) {
      const count = pending.filter((i) => i === index).length;
      assert(
        count === Number(expected[index] === "pending"),
        "one-rpc-per-host-and-browser",
        JSON.stringify({ pending, expected })
      );
      assert(
        shown[index] === expected[index],
        "only-its-own-reply-settles-a-row",
        JSON.stringify({ shown, expected })
      );
    }
  },
});
