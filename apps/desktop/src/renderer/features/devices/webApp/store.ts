/** Each Host's unacknowledged Web App announcements, as its feed last answered: the watcher writes, Devices reads. */
import { useSyncExternalStore } from "react";
import type { HostWebApp } from "./model.ts";

let hosts: ReadonlyMap<string, HostWebApp> = new Map();

const listeners = new Set<() => void>();

const publish = (next: ReadonlyMap<string, HostWebApp>) => {
  hosts = next;

  for (const listener of listeners) listener();
};

/** Sets one Host's announcements; null forgets the Host (its feed ended or it left). */
export const setHostWebApp = (hostKey: string, entry: HostWebApp | null) => {
  const next = new Map(hosts);

  if (entry === null) next.delete(hostKey);
  else next.set(hostKey, entry);

  publish(next);
};

export const webAppHosts = () => hosts;

export const subscribeWebApp = (listener: () => void) => {
  listeners.add(listener);

  return () => void listeners.delete(listener);
};

export const useWebAppHosts = () => useSyncExternalStore(subscribeWebApp, webAppHosts);

/** Tests share this store. */
export const resetWebAppHosts = () => publish(new Map());
