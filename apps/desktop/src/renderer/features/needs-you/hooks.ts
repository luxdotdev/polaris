import { useMemo, useSyncExternalStore } from "react";
import { useApp } from "../../shell/hooks.ts";
import { useNow } from "../../shell/useNow.ts";
import { useAllConstellations } from "../sessions/source.ts";
import { answeredHere } from "./answered.ts";
import { dismissed } from "./dismissed.ts";
import { applyDismissed, type DismissedInbox, type Dismissible } from "./model/dismissed.ts";
import {
  buildConstellationInbox,
  type ConstellationInbox,
  withConstellations,
} from "./model/constellation.ts";
import { useSharedView } from "../sharing/index.ts";
import { buildInbox, type Inbox, inboxKey } from "./model/inbox.ts";
import { dismiss } from "./dismissed.ts";
import { badgeOf, type NeedsYouView, needsYouViewOf } from "./model/view.ts";
import { useRequestedCount } from "../pulls/store.ts";

/** Constellation items grouped under their Leads (Paper C5). */
export const useConstellationInbox = (): ConstellationInbox => {
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);
  const views = useAllConstellations();

  return useMemo(() => buildConstellationInbox({ hosts, models, views }), [hosts, models, views]);
};

const useInboxAt = (now: number): DismissedInbox<Inbox> => {
  const own = useApp((s) => s.hosts);
  const shared = useApp((s) => s.sharedHosts);
  const models = useApp((s) => s.hostModels);
  const withMe = useSharedView();
  const answered = useSyncExternalStore(answeredHere.subscribe, answeredHere.get);

  // A contributor's Needs You is theirs to answer too; a commenter's session stays out.
  const hosts = useMemo(() => [...own, ...shared], [own, shared]);

  const watching = useMemo(
    () =>
      new Set(
        (withMe?.sessions ?? [])
          .filter((s) => s.role === "commenter")
          .map((s) => inboxKey(s.hostKey, s.sessionId))
      ),
    [withMe]
  );

  const hidden = useSyncExternalStore(dismissed.subscribe, dismissed.get);
  const constellations = useConstellationInbox();

  return useMemo(
    () =>
      applyDismissed(
        withConstellations(
          buildInbox({ hosts, models, now, answeredHere: answered, watching }),
          constellations
        ),
        hidden
      ),
    [hosts, models, now, answered, hidden, constellations, watching]
  );
};

/** The inbox as shown, with what this Mac dismissed: ages refresh every 30s. */
export const useInboxView = (): DismissedInbox<Inbox> => useInboxAt(useNow(30_000));

/** The inbox as shown: ages refresh every 30s and answers from elsewhere fade after a minute. */
export const useInbox = (): Inbox => useInboxView().inbox;

/**
 * The inbox without a clock, for the always-mounted publisher: its summary has no ages, so
 * an idle app doesn't wake for it.
 */
export const useInboxUntimedView = (): DismissedInbox<Inbox> => useInboxAt(0);

export const useInboxUntimed = (): Inbox => useInboxUntimedView().inbox;

/** Sessions dismissed from Needs You on this Mac that still need you (`inboxKey`). */
export const useQuietSessions = (): ReadonlySet<string> => useInboxUntimedView().quiet;

/** Sessions dismissed from Needs You on this Mac, whatever their state (`inboxKey`). */
export const useDismissedSessions = (): ReadonlySet<string> => useInboxUntimedView().dismissedHere;

export interface NeedsYouShown {
  readonly view: NeedsYouView;
  /** The inbox without the sessions shown under their Lead. */
  readonly inbox: Inbox;
  readonly constellations: ConstellationInbox;
  /** How many cards are dismissed on this Mac. */
  readonly hidden: number;
}

const useShown = ({ inbox: all, hidden }: DismissedInbox<Inbox>): NeedsYouShown => {
  const constellations = useConstellationInbox();
  const reviews = useRequestedCount();

  return useMemo(() => {
    const inbox = withoutConstellations(all, constellations);

    const view = needsYouViewOf({
      waiting: inbox.waiting.length,
      constellation: constellations.groups.reduce((n, g) => n + g.items.length, 0),
      also: inbox.also.length,
      answered: inbox.answered.length,
      reviews,
    });

    return { view, inbox, constellations, hidden };
  }, [all, hidden, constellations, reviews]);
};

/** What Needs You shows: the popover and the sidebar inbox read it (07-5). */
export const useNeedsYou = (): NeedsYouShown => useShown(useInboxView());

/** Every card that waits on you, Constellation items included: the Orchestrate and sidebar badges. */
export const useNeedsYouCount = (): number => badgeOf(useShown(useInboxUntimedView()).view);

/** The inbox without the sessions shown under their Lead (Constellation items). */
export const withoutConstellations = (inbox: Inbox, constellations: ConstellationInbox): Inbox => ({
  ...inbox,
  waiting: inbox.waiting.filter((w) => !constellations.sessions.has(w.key)),
  also: inbox.also.filter((a) => !constellations.sessions.has(a.key)),
});

/** What "Dismiss all" hides: every session card in the inbox (Paper 10, in the sidebar header). */
export const useDismissAll = (): {
  readonly items: ReadonlyArray<Dismissible>;
  readonly dismissAll: () => void;
} => {
  const { inbox } = useInboxUntimedView();
  const constellations = useConstellationInbox();

  return useMemo(() => {
    const shown = withoutConstellations(inbox, constellations);
    const items = [...shown.waiting, ...shown.also];

    return { items, dismissAll: () => dismiss(items) };
  }, [inbox, constellations]);
};
