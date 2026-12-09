import { useEffect, useState } from "react";
import type { IpcError, Result } from "../../../../shared/api.ts";

export type MemoryRead<T> = { readonly kind: "loading" } | Result<T>;

interface Read<T> {
  readonly key: string;
  readonly result: Result<T>;
}

/** Retain only the mounted scope's last successful read, and never accept a stale reply. */
export const useMemoryRead = <T>(
  key: string | null,
  load: () => Promise<Result<T>>,
  {
    delay = 0,
    retain = "",
    onAccessDenied,
  }: {
    readonly delay?: number;
    readonly retain?: string;
    readonly onAccessDenied?: () => void;
  } = {}
) => {
  const [read, setRead] = useState<Read<T> | null>(null);
  const [last, setLast] = useState<{ readonly retain: string; readonly value: T } | null>(null);

  useEffect(() => {
    if (key === null) return;
    let current = true;

    const fetch = async () => {
      const result = await load().catch((): Result<T> => ({
        ok: false,
        error: { code: "NotConnected", message: "Couldn’t reach the host." },
      }));

      if (!current) return;

      if (!result.ok && result.error.code === "UserAccessRequired") onAccessDenied?.();
      setRead({ key, result });
      setLast(result.ok ? { retain, value: result.value } : null);
    };

    const timer = delay > 0 ? setTimeout(() => void fetch(), delay) : null;

    if (timer === null) void fetch();

    return () => {
      current = false;

      if (timer !== null) clearTimeout(timer);
    };
  }, [key, load, delay, retain, onAccessDenied]);

  const value: MemoryRead<T> =
    read !== null && read.key === key ? read.result : { kind: "loading" };

  return { value, last: last?.retain === retain ? last.value : null };
};

export const memoryFailure = ({ code }: IpcError): string => {
  switch (code) {
    case "memory.conflict":
      return "This lesson changed. Reload it before saving or forgetting it.";
    case "memory.not-found":
      return "This lesson is no longer available in this scope.";
    case "memory.disabled":
      return "Shared memory is off on this host. Refresh to check the setting.";
    case "NotConnected":
      return "Couldn’t reach the host. Refresh before trying again.";
    case "UserAccessRequired":
      return "This desktop app needs user access on this host.";
    default:
      return "The host couldn’t complete the request. Try again.";
  }
};
