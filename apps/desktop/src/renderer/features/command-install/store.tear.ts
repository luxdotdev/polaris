/**
 * Interleaving model (ADR 0143) for the command install store (01-5): reads, installs,
 * uninstalls and dismisses, with main's whole-view replies in any order. A fake main applies each
 * request as it is sent, may refuse a change, and may see the Daemon come or go on its own; once
 * nothing is in flight after a refresh was asked, the store shows what main holds.
 */
import { choice, type Choice, expect, host, test } from "@anomaly/tear/mbt";
import type { PolarisApi, Result } from "../../../shared/api.ts";
import type { CommandInstallView } from "../../../shared/commandInstall.ts";
import { standInBridge } from "../bridge.ts";
import {
  changeCommandInstall,
  commandInstallStore,
  dismissCommandInstall,
  refreshCommandInstall,
  resetCommandInstall,
} from "./store.ts";

interface Main {
  installed: boolean;
  dismissed: boolean;
  available: boolean;
  /** The next change is refused and leaves main as it was. */
  refuse: boolean;
  /** Main changed without a request and no refresh was asked since. */
  stale: boolean;
  readonly replies: Array<() => void>;
}

type Act =
  | { readonly op: "refresh" }
  | { readonly op: "external" }
  | { readonly op: "install"; readonly origin: "settings" | "setup"; readonly refuse: boolean }
  | { readonly op: "uninstall" }
  | { readonly op: "dismiss" }
  | { readonly op: "reply"; readonly index: number };

interface Snap {
  readonly shown: string | null;
  readonly held: string;
  readonly inFlight: number;
  readonly busy: boolean;
  readonly stale: boolean;
  readonly problem: string | null;
  readonly offerProblem: string | null;
}

const viewOf = (main: Main): CommandInstallView => ({
  supported: true,
  available: main.available,
  dismissed: main.dismissed,
  links: [
    {
      location: "user",
      path: "/fixture/.local/bin/polaris",
      state: main.installed ? "installed" : "absent",
      onPath: true,
    },
  ],
});

const keyOf = (view: CommandInstallView | null) =>
  view === null ? null : `${view.links[0]?.state ?? "none"}/${view.dismissed}/${view.available}`;

const drain = () => new Promise((resolve) => setTimeout(resolve, 0));

const open = (): Main => {
  const main: Main = {
    installed: false,
    dismissed: false,
    available: true,
    refuse: false,
    stale: false,
    replies: [],
  };

  const api: PolarisApi = {
    request: (method, input) => {
      if (method === "commandInstall.dismiss") main.dismissed = true;

      const refused = method === "commandInstall.change" && main.refuse;

      main.refuse = false;

      if (method === "commandInstall.change" && !refused)
        // SAFETY: the store sends only commandInstall.change's input with this method.
        main.installed = (input as { readonly action: string }).action === "install";

      const reply: Result<CommandInstallView> = refused
        ? { ok: false, error: { code: "Refused", message: "refused" } }
        : { ok: true, value: viewOf(main) };

      // SAFETY: the store requests only CommandInstallView-returning methods.
      return new Promise((resolve) => main.replies.push(() => resolve(reply))) as never;
    },
    subscribe: () => () => {},
    onAppEvent: () => () => {},
  };

  resetCommandInstall();
  standInBridge(api);

  return main;
};

const commandHost = host<Main, Act, null, Snap>({
  open,
  async act(main, a) {
    if (a.op === "refresh") {
      main.stale = false;
      void refreshCommandInstall();
    } else if (a.op === "external") {
      main.available = !main.available;
      main.stale = true;
    } else if (a.op === "install") {
      main.refuse = a.refuse && !commandInstallStore.getState().busy;
      void changeCommandInstall("install", "user", a.origin);
    } else if (a.op === "uninstall") void changeCommandInstall("uninstall", "user");
    else if (a.op === "dismiss") void dismissCommandInstall();
    else main.replies.splice(a.index, 1)[0]?.();
    await drain();

    return null;
  },
  observe: (main) => {
    const state = commandInstallStore.getState();

    return {
      shown: keyOf(state.view),
      held: keyOf(viewOf(main)) ?? "",
      inFlight: main.replies.length,
      busy: state.busy,
      stale: main.stale,
      problem: state.problem,
      offerProblem: state.offerProblem,
    };
  },
  async close(main) {
    for (const reply of main.replies.splice(0)) reply();
    await drain();
    standInBridge(null);
    resetCommandInstall();
  },
});

export default test<Act, null, { command: typeof commandHost }>({
  id: "command-install-store",
  maxSteps: 12,
  concurrency: 2,
  hosts: { command: commandHost },
  state: () => null,
  choices(w): Choice<Act>[] {
    const out: Choice<Act>[] = [
      choice<Act>({ op: "refresh" }, 3),
      choice<Act>({ op: "external" }, 2),
      choice<Act>({ op: "install", origin: "settings", refuse: false }, 2),
      choice<Act>({ op: "install", origin: "settings", refuse: true }, 1),
      choice<Act>({ op: "install", origin: "setup", refuse: true }, 1),
      choice<Act>({ op: "uninstall" }, 2),
      choice<Act>({ op: "dismiss" }, 2),
    ];

    for (let index = 0; index < w.snapshots.command.inFlight; index++)
      out.push(choice<Act>({ op: "reply", index }, 4));

    return out;
  },
  act(w, a) {
    w.hosts.command.send(a);
  },
  check(w) {
    const snap = w.snapshots.command;

    if (snap.inFlight === 0) expect(snap.busy, "a-settled-store-is-not-busy").toEqual(false);

    if (snap.inFlight === 0 && !snap.stale && snap.problem === null && snap.shown !== null)
      expect(snap.shown, "a-settled-card-shows-what-main-holds").toEqual(snap.held);

    if (snap.offerProblem !== null)
      expect(snap.problem, "the-setup-rows-problem-is-the-cards-too").toEqual(snap.offerProblem);
  },
});
