/**
 * Each Host's `usage.codexbar` ("Read limits from CodexBar") for every mount of the Usage page.
 * The Daemon has no settings watch, so the page reads when it opens and on each connection. A Host
 * has one request out at a time; if a reconnect or a lost reply leaves its answer in doubt, the
 * Host is read again once it settles, while a page still shows it (ENG-1281).
 */
import { useEffect } from "react";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import type { Result } from "../../../shared/api.ts";
import { useApp } from "../../shell/hooks.ts";
import { polaris } from "../bridge.ts";
import { keepPlanLimitHosts, setCodexBarOff } from "../harness/index.ts";
import {
  type CodexBarSetting,
  canFlip,
  canRead,
  flipped,
  readSettled,
  readStarted,
  UNREAD,
  writeLost,
  writeSettled,
} from "./model/byHost.ts";

export interface CodexBarClient {
  readonly read: (hostKey: string) => Promise<Result<boolean | null>>;
  readonly write: (hostKey: string, enabled: boolean) => Promise<Result<null>>;
}

const ipcClient: CodexBarClient = {
  read: async (hostKey) => polaris().request("usage.codexbar", { hostKey }),
  write: async (hostKey, enabled) => polaris().request("usage.setCodexbar", { hostKey, enabled }),
};

/** `settings.set`'s own errors. Any other failure may have come after the Host stored the value. */
const REFUSALS: ReadonlySet<string> = new Set([
  "SettingsError",
  "NotFound",
  "Unsupported",
  "NotGranted",
]);

const rejected = (cause: unknown): Result<never> => ({
  ok: false,
  error: { code: "Unknown", message: cause instanceof Error ? cause.message : String(cause) },
});

/** A page showing a Host, or a request sent to it, on the connection it had then. */
interface OnConnection {
  readonly epoch: number | undefined;
}

const confirmedOff = (s: CodexBarSetting) => s.known && s.op === null && s.confirmed === false;

/** `onConfirmed` hears each value a Host confirms: whether its CodexBar is off. */
export const createCodexBar = (
  client: CodexBarClient,
  onConfirmed: (hostKey: string, off: boolean) => void
) => {
  const store = createStore<Readonly<Record<string, CodexBarSetting>>>(() => ({}));
  /** The pages showing each Host, the newest last. */
  const pages = new Map<string, Set<OnConnection>>();
  /** Each Host's request in flight; an answer to any other is dropped. */
  const flights = new Map<string, OnConnection>();

  const of = (hostKey: string) => store.getState()[hostKey] ?? UNREAD;

  const update = (hostKey: string, next: (s: CodexBarSetting) => CodexBarSetting) => {
    const settled = next(of(hostKey));

    store.setState({ [hostKey]: settled });

    if (settled.known && settled.op === null) onConfirmed(hostKey, confirmedOff(settled));
  };

  const shownOn = (hostKey: string) => [...(pages.get(hostKey) ?? [])].at(-1);

  /** Sends one request; `settle` folds its answer in, and says when it leaves the value in doubt. */
  const send = async <A>(
    hostKey: string,
    request: () => Promise<Result<A>>,
    settle: (result: Result<A>) => { readonly inDoubt: boolean }
  ) => {
    const flight: OnConnection = { epoch: shownOn(hostKey)?.epoch };

    flights.set(hostKey, flight);
    const result = await request().catch(rejected);

    // The Host was removed, and its key may be another machine's by now.
    if (flights.get(hostKey) !== flight) return;
    flights.delete(hostKey);
    const { inDoubt } = settle(result);
    const page = shownOn(hostKey);

    if (page !== undefined && (inDoubt || page.epoch !== flight.epoch)) read(hostKey);
  };

  /** Reads the Host unless a request is in flight. */
  const read = (hostKey: string) => {
    if (!canRead(of(hostKey))) return;
    update(hostKey, readStarted);
    void send(
      hostKey,
      () => client.read(hostKey),
      (result) => {
        update(hostKey, (s) => readSettled(s, result.ok ? result : { ok: false }));

        return { inDoubt: false };
      }
    );
  };

  /** Writes a flip; the switch shows it until the Host confirms or refuses. */
  const flip = (hostKey: string, enabled: boolean) => {
    if (!canFlip(of(hostKey))) return;
    update(hostKey, (s) => flipped(s, enabled));
    void send(
      hostKey,
      () => client.write(hostKey, enabled),
      (result) => {
        const inDoubt = !result.ok && !REFUSALS.has(result.error.code);

        update(hostKey, (s) => {
          if (result.ok) return writeSettled(s, { ok: true });

          return inDoubt
            ? writeLost(s)
            : writeSettled(s, { ok: false, message: result.error.message });
        });

        return { inDoubt };
      }
    );
  };

  /** A page shows the Host on this connection: reads it now, and until released keeps it settled. */
  const show = (hostKey: string, epoch: number) => {
    const page: OnConnection = { epoch };
    const showing = pages.get(hostKey) ?? new Set<OnConnection>();

    pages.set(hostKey, showing.add(page));
    read(hostKey);

    return () => {
      showing.delete(page);

      if (showing.size === 0 && pages.get(hostKey) === showing) pages.delete(hostKey);
    };
  };

  /** Forgets every other Host, and any answer still due from one. */
  const keepHosts = (hostKeys: ReadonlySet<string>) => {
    for (const hostKey of flights.keys()) if (!hostKeys.has(hostKey)) flights.delete(hostKey);
    const all = Object.entries(store.getState());
    const kept = all.filter(([hostKey]) => hostKeys.has(hostKey));

    if (kept.length < all.length) store.setState(Object.fromEntries(kept), true);
  };

  return { store, flip, show, keepHosts };
};

const codexBar = createCodexBar(ipcClient, (hostKey, off) => setCodexBarOff(hostKey, off));

export const codexBarStore = codexBar.store;

export const flipCodexBar = codexBar.flip;

export const showCodexBar = codexBar.show;

/** The Host confirmed CodexBar off: its readings are left out until it's on again. */
export const codexBarOffAt = (hostKey: string) =>
  confirmedOff(codexBarStore.getState()[hostKey] ?? UNREAD);

export const useCodexBarSettings = () => useStore(codexBarStore, (s) => s);

/** Mounted once in the app: a removed Host's switch and limits never reach a machine reusing its key. */
export const CodexBarHosts = () => {
  const joined = useApp((s) => s.hosts.map((h) => h.key).join("\u0000"));

  useEffect(() => {
    const hostKeys = new Set(joined.split("\u0000"));

    codexBar.keepHosts(hostKeys);
    keepPlanLimitHosts(hostKeys);
  }, [joined]);

  return null;
};
