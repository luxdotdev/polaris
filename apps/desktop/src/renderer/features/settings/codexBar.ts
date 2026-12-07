/**
 * Each Host's `usage.codexbar` ("Read limits from CodexBar") for every mount of the Usage page.
 * The Daemon has no settings watch, so the page asks for a read when it opens; a flip writes and
 * waits for the Host's answer. Requests outlive the page, and each lands here.
 */
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import { polaris } from "../bridge.ts";
import { setCodexBarOff } from "../harness/index.ts";
import {
  type CodexBarSetting,
  canFlip,
  canRead,
  flipped,
  readSettled,
  readStarted,
  UNREAD,
  writeSettled,
} from "./model/byHost.ts";

export const codexBarStore = createStore<Readonly<Record<string, CodexBarSetting>>>(() => ({}));

const of = (hostKey: string) => codexBarStore.getState()[hostKey] ?? UNREAD;

const update = (hostKey: string, next: (s: CodexBarSetting) => CodexBarSetting) => {
  codexBarStore.setState((all) => ({ ...all, [hostKey]: next(all[hostKey] ?? UNREAD) }), true);
  const settled = of(hostKey);

  // The picker and composer drop this Host's CodexBar readings once it confirms off.
  if (settled.known && settled.op === null) setCodexBarOff(hostKey, codexBarOffAt(hostKey));
};

/** The Host confirmed CodexBar off: its readings are left out until it's on again. */
export const codexBarOffAt = (hostKey: string) => {
  const s = of(hostKey);

  return s.known && s.op === null && s.confirmed === false;
};

/** Reads the Host's setting unless a request is in flight; that request's answer is newer. */
export const refreshCodexBar = (hostKey: string) => {
  if (!canRead(of(hostKey))) return;
  update(hostKey, readStarted);
  void polaris()
    .request("usage.codexbar", { hostKey })
    .then((result) => {
      const answer = result.ok
        ? ({ ok: true, value: result.value } as const)
        : ({ ok: false } as const);

      update(hostKey, (s) => readSettled(s, answer));
    });
};

/** Writes a flip; the switch shows it until the Host confirms or refuses. */
export const flipCodexBar = (hostKey: string, enabled: boolean) => {
  if (!canFlip(of(hostKey))) return;
  update(hostKey, (s) => flipped(s, enabled));
  void polaris()
    .request("usage.setCodexbar", { hostKey, enabled })
    .then((result) => {
      const answer = result.ok
        ? ({ ok: true } as const)
        : ({ ok: false, message: result.error.message } as const);

      update(hostKey, (s) => writeSettled(s, answer));
    });
};

export const useCodexBarSettings = () => useStore(codexBarStore, (s) => s);
