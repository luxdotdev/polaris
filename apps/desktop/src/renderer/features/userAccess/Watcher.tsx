/**
 * Mounted once in the app: watches user access on every connected Host that enrols desktop apps,
 * and asks, in a toast that stays, about each new request while this app holds user access. A
 * toast lasts while its request is open on a watched Host and unanswered (15-10).
 */
import { dismissToast, PixelKeyIcon, showToast } from "@polaris/ui";
import { createElement, useEffect } from "react";
import type { HostView } from "../../../shared/api.ts";
import type { UserAccessView } from "../../../shared/userAccessContract.ts";
import { polaris } from "../bridge.ts";
import { useApp } from "../../shell/hooks.ts";
import { allowRequest, answerKey, answers, denyRequest, isAnswered } from "./actions.ts";
import { CAPABILITY, requestBody, requestTitle } from "./model.ts";
import { setUserAccess } from "./store.ts";

/** The toast up for each request asked about, by Host and request: a feed's repeats don't ask twice. */
const asked = new Map<string, string | number>();

/** Answers still out for requests gone from their feed: forgotten as each reply lands. */
const gone = new Set<string>();

/** Takes down each toast of `hostKey` not in `open`, and forgets the answers of its gone requests. */
const settle = (hostKey: string, open: ReadonlySet<string>) => {
  const mine = (key: string) => key.startsWith(`${hostKey}\u0000`) && !open.has(key);

  for (const [key, toast] of asked) {
    if (!mine(key)) continue;
    dismissToast(toast);
    asked.delete(key);

    if (answers.get(key).value === "pending") gone.add(key);
  }

  for (const key of open) gone.delete(key);
  answers.forgetSettled(mine);
};

answers.subscribe(() => {
  // A request answered on the host page takes its toast down at once.
  for (const [key, toast] of asked) {
    if (answers.get(key).value === "idle" || answers.get(key).value === "failed") continue;
    dismissToast(toast);
  }

  // A reply for a request no longer open is forgotten, so a later request with its id is asked.
  for (const key of gone) {
    if (answers.get(key).value === "pending") continue;
    gone.delete(key);
    answers.forget(key);
  }
});

export const resetUserAccessWatcher = () => {
  for (const toast of asked.values()) dismissToast(toast);
  asked.clear();
  gone.clear();
  answers.clear();
};

/** Only a desktop app that holds user access is asked; its toasts are what the view lists. */
const ask = (hostKey: string, host: string, state: UserAccessView) => {
  const requests = state.standing === "held" ? state.requests : [];

  settle(hostKey, new Set(requests.map((request) => answerKey(hostKey, request.id))));

  for (const request of requests) {
    const key = answerKey(hostKey, request.id);

    if (asked.has(key) || isAnswered(hostKey, request.id)) continue;

    const toast = showToast({
      source: "starlight",
      icon: createElement(PixelKeyIcon, { size: 16 }),
      title: requestTitle(request, host),
      message: requestBody(request, host),
      duration: Number.POSITIVE_INFINITY,
      action: { label: "Allow", onAction: () => void allowRequest(hostKey, request) },
      secondaryAction: {
        label: "Deny",
        emphasis: "secondary",
        onAction: () => void denyRequest(hostKey, request),
      },
    });

    asked.set(key, toast);
  }
};

/** One Host's feed, for one connection under one name: a reconnect or a rename asks afresh. */
const HostWatch = ({
  hostKey,
  label,
  epoch,
}: {
  readonly hostKey: string;
  readonly label: string;
  readonly epoch: number;
}) => {
  useEffect(() => {
    const stop = polaris().subscribe(
      "userAccess.watch",
      { hostKey },
      {
        items: (items) => {
          const last = items.at(-1);

          if (last === undefined) return;
          setUserAccess(hostKey, last);
          ask(hostKey, label, last);
        },
        end: () => {
          setUserAccess(hostKey, null);
          settle(hostKey, new Set());
        },
      }
    );

    return () => {
      stop();
      setUserAccess(hostKey, null);
      settle(hostKey, new Set());
    };
  }, [hostKey, label, epoch]);

  return null;
};

const watched = (host: HostView) =>
  host.status.state === "connected" && host.status.capabilities.includes(CAPABILITY);

export const UserAccessWatcher = () => {
  const hosts = useApp((s) => s.hosts);

  return hosts
    .filter(watched)
    .map((h) => <HostWatch key={h.key} hostKey={h.key} label={h.label} epoch={h.status.epoch} />);
};
