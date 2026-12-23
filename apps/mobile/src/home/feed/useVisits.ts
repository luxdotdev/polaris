/** Runs the visit timer on the agent session in front, whichever screen shows it. */
import type { Command } from "@polaris/protocol";
import { useEffect, useState } from "react";
import { AppState } from "react-native";
import type { Route } from "../../navigation/route.ts";
import { useHost } from "../../runtime/hosts.tsx";
import { newCommandId } from "../model/respond.ts";
import { homeHostsOf, useFollowedHosts } from "./useFollowedHosts.ts";
import { type Schedule, stay, unseenInView } from "./visits.ts";

const useAppActive = (): boolean => {
  const [active, setActive] = useState(AppState.currentState === "active");

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => setActive(state === "active"));

    return () => listener.remove();
  }, []);

  return active;
};

const after: Schedule = (run, delayMs) => {
  const timer = setTimeout(run, delayMs);

  return () => clearTimeout(timer);
};

export const useVisits = (front: Route) => {
  const hosts = useFollowedHosts();
  const unseen = unseenInView(homeHostsOf(hosts), front, useAppActive());
  const hostId = unseen?.hostId ?? null;
  const sessionId = unseen?.sessionId ?? null;
  const since = unseen?.since ?? null;
  const connection = useHost(hostId ?? "");

  useEffect(() => {
    if (connection === null || sessionId === null || since === null) return;

    // A visit is not an action the user took: a refused or lost mark stays quiet.
    const send = (command: Command) =>
      void connection
        .run((client) => client.dispatch({ commandId: newCommandId(), command }))
        .catch(() => undefined);

    // `since` restarts the stay: a Turn that ends while its thread is open is a new thing to see.
    return stay({ sessionId, since }, send, after);
  }, [connection, sessionId, since]);
};
