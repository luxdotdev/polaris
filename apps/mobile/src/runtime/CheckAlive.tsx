/**
 * Coming back from the background, every Host, shared ones too, proves it still answers or is
 * tried again at once (ADR 0167). Control Centre or a banner only makes the app inactive, which
 * suspends nothing, so that asks nothing. Mount once, under HostsProvider.
 */
import { useEffect, useRef } from "react";
import { AppState } from "react-native";
import { useHostRegistry } from "./hosts.tsx";

export const CheckAlive = () => {
  const { hosts, shared } = useHostRegistry();
  const left = useRef(AppState.currentState === "background");

  useEffect(() => {
    const listener = AppState.addEventListener("change", (state) => {
      if (state === "background") left.current = true;

      if (state !== "active" || !left.current) return;
      left.current = false;

      for (const host of [...hosts, ...shared]) host.checkAlive();
    });

    return () => listener.remove();
  }, [hosts, shared]);

  return null;
};
