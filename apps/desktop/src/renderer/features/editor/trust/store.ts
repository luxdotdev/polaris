import type * as P from "@polaris/protocol";
import { Predicate } from "effect";
import { useStore } from "zustand";
import { createStore } from "zustand/vanilla";
import {
  decisionOf,
  providerName,
  trustScopeKey,
  type TrustAsk,
  type TrustPhase,
  type TrustStatus,
} from "./model.ts";

interface TrustState {
  /** Open asks by scope key. */
  readonly asks: Readonly<Record<string, TrustAsk>>;
  /** Each open file's scope key, so every file of a Workspace or its Worktrees shares one ask. */
  readonly files: Readonly<Record<string, string>>;
  /** The revision each scope was last decided at; an ask at or below it never shows again. */
  readonly settled: Readonly<Record<string, number>>;
  /** The latest status per scope, for which TypeScript runs. */
  readonly statuses: Readonly<Record<string, TrustStatus>>;
  /** Each open file's checkout, for Trust changes from the Command Palette. */
  readonly targets: Readonly<Record<string, TrustTarget>>;
  /** The latest decision per scope, from every discovery: the banner reads it when no ask came. */
  readonly trusts: Readonly<Record<string, typeof P.LanguageTrust.Type>>;
  /** Each known Workspace's scope key, by `workspaceTrustKey`, so the banner needs no open file. */
  readonly workspaces: Readonly<Record<string, string>>;
  /** Scopes whose banner got Not now; it stays hidden until the app restarts. */
  readonly dismissed: Readonly<Record<string, true>>;
}

export const trustStore = createStore<TrustState>(() => ({
  asks: {},
  files: {},
  settled: {},
  statuses: {},
  targets: {},
  trusts: {},
  workspaces: {},
  dismissed: {},
}));

export const workspaceTrustKey = (hostKey: string, workspaceId: string) =>
  JSON.stringify([hostKey, workspaceId]);

const without = <V>(record: Readonly<Record<string, V>>, key: string) =>
  Object.fromEntries(Object.entries(record).filter(([k]) => k !== key));

export interface TrustTarget {
  readonly hostKey: string;
  readonly checkout: P.LanguageCheckout;
  readonly path: string;
}

/** Keeps the newest decision for a scope; an older one arriving late never wins. */
const trustArrived = (hostKey: string, trust: typeof P.LanguageTrust.Type) => {
  const key = trustScopeKey(hostKey, trust.scope);
  const workspace = workspaceTrustKey(hostKey, trust.scope.workspaceId);

  trustStore.setState((state) => {
    const known = state.trusts[key];
    const fresh = known === undefined || known.revision < trust.revision;

    const placed =
      !Predicate.isTagged(trust.scope, "Workspace") || state.workspaces[workspace] === key;

    if (!fresh && placed) return state;

    return {
      trusts: fresh ? { ...state.trusts, [key]: trust } : state.trusts,
      workspaces: placed ? state.workspaces : { ...state.workspaces, [workspace]: key },
    };
  });

  return key;
};

/** A decision read or set by scope alone (Settings, the banner): settles any card it answers. */
export const trustDecided = (hostKey: string, trust: typeof P.LanguageTrust.Type) => {
  const key = trustArrived(hostKey, trust);

  if (decisionOf(trust) === "undecided") return;

  trustStore.setState((state) => ({
    asks: without(state.asks, key),
    settled: { ...state.settled, [key]: Math.max(state.settled[key] ?? 0, trust.revision) },
  }));
};

/** Folds a Trust status from the Daemon (discovery or a change) into the open asks. */
export const trustStatusArrived = (target: TrustTarget, status: TrustStatus) => {
  const key = trustScopeKey(target.hostKey, status.trust.scope);
  const known = trustStore.getState().statuses[key];

  if (known === undefined || known.trust.revision <= status.trust.revision)
    trustStore.setState((state) => ({ statuses: { ...state.statuses, [key]: status } }));
  trustArrived(target.hostKey, status.trust);

  trustStore.setState((state) => {
    const current = state.asks[key];

    if (decisionOf(status.trust) !== "undecided") {
      return {
        asks: without(state.asks, key),
        settled: { ...state.settled, [key]: status.trust.revision },
      };
    }

    if (current !== undefined) {
      return current.phase.kind === "submitting"
        ? state
        : { asks: { ...state.asks, [key]: { ...current, status } } };
    }

    const settled = state.settled[key];

    if (!status.ask || (settled !== undefined && status.trust.revision <= settled)) return state;

    return { asks: { ...state.asks, [key]: { ...target, status, phase: { kind: "asking" } } } };
  });
};

/** Open files whose Trust scope changed revision: a provider blocked on Trust has no context to restart. */
export const trustChangedFiles = (state: TrustState, previous: TrustState) => {
  const scopes = new Set(
    Object.entries(state.trusts)
      .filter(([key, value]) => {
        const before = previous.trusts[key];

        return before !== undefined && value.revision !== before.revision;
      })
      .map(([key]) => key)
  );

  return new Set(
    Object.entries(state.files)
      .filter(([, scope]) => scopes.has(scope))
      .map(([file]) => file)
  );
};

/** Discovery tells which scope a file belongs to, and may carry the Daemon's ask. */
export const trustDiscovered = (
  target: TrustTarget,
  file: string,
  discovery: typeof P.LanguageDiscovery.Type
) => {
  const key = trustScopeKey(target.hostKey, discovery.trust.scope);

  trustStore.setState((state) =>
    state.files[file] === key && state.targets[file] === target
      ? state
      : { files: { ...state.files, [file]: key }, targets: { ...state.targets, [file]: target } }
  );

  trustArrived(target.hostKey, discovery.trust);

  if (discovery.trustRequest != null) trustStatusArrived(target, discovery.trustRequest);
};

export const setTrustPhase = (key: string, phase: TrustPhase) =>
  trustStore.setState((state) => {
    const current = state.asks[key];

    return current === undefined
      ? state
      : { asks: { ...state.asks, [key]: { ...current, phase } } };
  });

export const useTrustAsk = (file: string) => {
  const key = useStore(trustStore, (state) => state.files[file] ?? null);
  const ask = useStore(trustStore, (state) => (key === null ? null : (state.asks[key] ?? null)));

  return key === null || ask === null ? null : { key, ask };
};

const statusOf = (state: TrustState, file: string) => {
  const key = state.files[file];

  return key === undefined ? null : (state.statuses[key] ?? null);
};

/** The focused file's checkout and its scope's latest status, once discovery has said. */
export const trustOfFile = (file: string) => {
  const state = trustStore.getState();
  const target = state.targets[file];
  const status = statusOf(state, file);

  return target === undefined || status === null ? null : { target, status };
};

/** The provider's name for an open file, from the Daemon's latest Trust status for its scope. */
export const providerLabel = (file: string, providerId: string) =>
  providerName(providerId, statusOf(trustStore.getState(), file));

export const useProviderLabels = (file: string, providerIds: readonly string[]) => {
  const status = useStore(trustStore, (state) => statusOf(state, file));

  return providerIds.map((id) => providerName(id, status));
};

/** The Daemon's latest Trust status for an open file's scope, if discovery has placed it. */
export const useTrustStatus = (file: string) =>
  useStore(trustStore, (state) => statusOf(state, file));

/** Not now on the banner: hidden for this scope until the app restarts, nothing sent. */
export const dismissTrustBanner = (key: string) =>
  trustStore.setState((state) => ({ dismissed: { ...state.dismissed, [key]: true } }));

/** The banner's scope key for a Workspace, or null when it shouldn't show. */
export const trustBannerScope = (state: TrustState, hostKey: string, workspaceId: string) => {
  const key = state.workspaces[workspaceTrustKey(hostKey, workspaceId)];
  const trust = key === undefined ? undefined : state.trusts[key];

  if (key === undefined || trust === undefined) return null;

  const hidden =
    decisionOf(trust) !== "undecided" ||
    state.asks[key] !== undefined ||
    state.dismissed[key] === true;

  return hidden ? null : key;
};

/**
 * The banner for the editor's Workspace (its Worktrees too): shown while it is undecided, no card
 * is asking, and Not now hasn't hidden it. A Review Checkout only ever asks through the card.
 */
export const useTrustBanner = (hostKey: string, workspaceId: string) => {
  const key = useStore(trustStore, (state) => trustBannerScope(state, hostKey, workspaceId));

  const trust = useStore(trustStore, (state) =>
    key === null ? null : (state.trusts[key] ?? null)
  );

  return key === null || trust === null ? null : { key, trust };
};

/** The latest Trust decision known for a Workspace, from discovery, Settings or the banner. */
export const useWorkspaceTrust = (hostKey: string, workspaceId: string) =>
  useStore(trustStore, (state) => {
    const key = state.workspaces[workspaceTrustKey(hostKey, workspaceId)];

    return key === undefined ? null : (state.trusts[key] ?? null);
  });

/** An open file's checkout in a scope, to read its full status again after a change. */
export const targetInScope = (key: string) => {
  const state = trustStore.getState();
  const file = Object.keys(state.files).find((candidate) => state.files[candidate] === key);

  return file === undefined ? null : (state.targets[file] ?? null);
};
