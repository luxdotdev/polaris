/**
 * The shell on an iPhone Duo (DESIGN.md, iPhone Duo; Paper D6–D9). The screen on top stays
 * mounted in one place whatever the posture; folding only moves and resizes it and adds the
 * second half, so the focus and the navigation never change with the hinge.
 */
import { mobileType } from "@polaris/ui/tokens";
import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  Keyboard,
  StyleSheet,
  Text,
  useWindowDimensions,
  View,
  type ViewStyle,
} from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { useNavigation } from "../navigation/navigation.ts";
import { themedStyles } from "../theme/index.ts";
import type { ThreadFocus } from "../thread/Row.tsx";
import { OutputPane, type OutputTab } from "../constellation/output/OutputPane.tsx";
import {
  type Arrangement,
  arrangementOf,
  composerMinHeight,
  frontOf,
  type LeadThread,
  stacked,
} from "./arrangement.ts";
import { ContextPane } from "./ContextPane.tsx";
import { Monitor } from "./Monitor.tsx";
import { paneInsets, type Posture, type Rect } from "./posture.ts";
import { LayoutMetricsObserver } from "./layoutMetrics.tsx";
import { useEdgeInsets } from "./useEdgeInsets.ts";
import { OcclusionsContext, usePosture } from "./usePosture.ts";

/** What the thread route takes from the Duo; all absent with one pane. */
export interface DuoThread {
  readonly onFocus?: (focus: ThreadFocus) => void;
  readonly focusedKey?: string | null;
  readonly composerSlot?: "inline" | { readonly minHeight: number };
}

const DuoThreadContext = createContext<DuoThread>({});

export const useDuoThread = (): DuoThread => useContext(DuoThreadContext);

type AnnounceLead = (lead: LeadThread) => () => void;

const LeadsContext = createContext<AnnounceLead>(() => () => undefined);

/** A constellation screen names its Lead's agent session while mounted, so the Duo arranges it. */
export const useLeadThread = (hostId: string, constellationId: string, sessionId: string): void => {
  const announce = useContext(LeadsContext);

  useEffect(() => {
    const leave = announce({ hostId, constellationId, sessionId });

    return leave;
  }, [announce, hostId, constellationId, sessionId]);
};

/** The Lead threads the mounted constellation screens named, and how they name one. */
const useLeads = () => {
  const [leads, setLeads] = useState<ReadonlyArray<LeadThread>>([]);

  const announce = useCallback<AnnounceLead>((lead) => {
    setLeads((shown) => [...shown, lead]);

    return () => setLeads((shown) => shown.filter((other) => other !== lead));
  }, []);

  return { leads, announce };
};

const useKeyboardHeight = () => {
  const [height, setHeight] = useState(0);

  useEffect(() => {
    const shown = Keyboard.addListener("keyboardWillShow", (e) =>
      setHeight(e.endCoordinates.height)
    );

    const hidden = Keyboard.addListener("keyboardWillHide", () => setHeight(0));

    return () => {
      shown.remove();
      hidden.remove();
    };
  }, []);

  return height;
};

const placed = (rect: Rect): ViewStyle => ({
  position: "absolute",
  left: rect.x,
  top: rect.y,
  width: rect.width,
  height: rect.height,
});

/** The second half placed, padded off the window edges it touches, on the panel ground. */
const SecondHalf = ({ rect, children }: { readonly rect: Rect; readonly children: ReactNode }) => {
  const styles = useStyles();
  const edges = useEdgeInsets(rect);

  return (
    <View
      style={[
        placed(rect),
        styles.second,
        {
          paddingTop: edges.top,
          paddingRight: edges.right,
          paddingBottom: edges.bottom,
          paddingLeft: edges.left,
        },
      ]}
    >
      {children}
    </View>
  );
};

const HIDDEN: ViewStyle = { display: "none" };

const windowRect = (window: { readonly width: number; readonly height: number }): Rect => ({
  x: 0,
  y: 0,
  width: window.width,
  height: window.height,
});

/** Where the screen on top stands when it shares the window with a second half. */
const primaryRect = (arrangement: Arrangement): Rect | null =>
  arrangement.kind === "output" || arrangement.kind === "aside" ? arrangement.first : null;

const primaryStyle = (arrangement: Arrangement): ViewStyle | null => {
  switch (arrangement.kind) {
    case "output":
    case "aside":
      return placed(arrangement.first);
    case "monitor":
      return HIDDEN;
    default:
      return null;
  }
};

/** Focus and Output tab per agent session, kept above the screens so a posture change keeps them. */
const useFocus = () => {
  const [chosen, setChosen] = useState<ReadonlyMap<string, ThreadFocus>>(new Map());
  const [shown, setShown] = useState<ReadonlyMap<string, string>>(new Map());
  const [tabs, setTabs] = useState<ReadonlyMap<string, OutputTab>>(new Map());

  const tab = useCallback(
    (session: string, next: OutputTab) => setTabs((m) => new Map(m).set(session, next)),
    []
  );

  // What the thread focuses shows in Changes.
  const choose = useCallback(
    (session: string, focus: ThreadFocus) => {
      setChosen((m) => new Map(m).set(session, focus));
      tab(session, "changes");
    },
    [tab]
  );

  const show = useCallback(
    (session: string, key: string) =>
      setShown((m) => (m.get(session) === key ? m : new Map(m).set(session, key))),
    []
  );

  return { chosen, shown, choose, show, tabs, tab };
};

const Aside = ({ below }: { readonly below: boolean }) => {
  const styles = useStyles();

  return (
    <View style={[styles.aside, below ? styles.asideBelow : styles.asideBeside]}>
      <Text style={styles.asideText}>
        Open an agent session, and what you tap in it shows here.
      </Text>
    </View>
  );
};

/** The screen on top and the second half, as the posture arranges them. */
const Arranged = ({
  posture,
  leads,
  children,
}: {
  readonly posture: Posture;
  readonly leads: ReadonlyArray<LeadThread>;
  readonly children: ReactNode;
}) => {
  const styles = useStyles();
  const navigation = useNavigation();
  const keyboard = useKeyboardHeight();
  const insets = useSafeAreaInsets();
  const window = useWindowDimensions();
  const focus = useFocus();
  const occlusions = useContext(OcclusionsContext);
  const top = frontOf(navigation.top, leads);
  const arrangement = arrangementOf(posture, top);
  const session = top.screen === "thread" ? `${top.hostId}/${top.sessionId}` : null;

  const thread = useMemo<DuoThread>(() => {
    if (session === null) return {};

    if (arrangement.kind === "output")
      return {
        onFocus: (f: ThreadFocus) => focus.choose(session, f),
        focusedKey: focus.shown.get(session) ?? null,
      };

    if (arrangement.kind === "laptop")
      return {
        composerSlot: {
          minHeight: composerMinHeight(
            arrangement.bottom,
            arrangement.division,
            keyboard,
            insets.bottom
          ),
        },
      };

    return {};
  }, [arrangement, session, focus, keyboard, insets.bottom]);

  const primary = primaryRect(arrangement);

  return (
    <View style={styles.fill}>
      <View style={[styles.fill, primaryStyle(arrangement)]}>
        {/* A half sees only the insets of the window edges it touches, not the other half's cutout. */}
        <SafeAreaInsetsContext.Provider
          value={paneInsets(primary ?? windowRect(window), window, insets, occlusions)}
        >
          <DuoThreadContext.Provider value={thread}>{children}</DuoThreadContext.Provider>
        </SafeAreaInsetsContext.Provider>
      </View>
      {arrangement.kind === "output" && top.screen === "thread" && session !== null ? (
        <SecondHalf rect={arrangement.second}>
          <OutputPane
            key={session}
            hostId={top.hostId}
            sessionId={top.sessionId}
            tab={focus.tabs.get(session) ?? null}
            onTab={(next) => focus.tab(session, next)}
            compact={stacked(arrangement.first, arrangement.second)}
            onOpenReview={() =>
              navigation.push({
                screen: "review",
                hostId: top.hostId,
                sessionId: top.sessionId,
                turnId: null,
              })
            }
            onOpenSession={(hostId, sessionId) =>
              navigation.push({ screen: "thread", hostId, sessionId })
            }
            changes={
              <ContextPane
                hostId={top.hostId}
                sessionId={top.sessionId}
                focus={focus.chosen.get(session) ?? null}
                onFocus={(f) => focus.choose(session, f)}
                onShown={(key) => focus.show(session, key)}
                onOpenReview={(turnId) =>
                  navigation.push({
                    screen: "review",
                    hostId: top.hostId,
                    sessionId: top.sessionId,
                    turnId,
                  })
                }
              />
            }
          />
        </SecondHalf>
      ) : null}
      {arrangement.kind === "aside" ? (
        <SecondHalf rect={arrangement.second}>
          <Aside below={stacked(arrangement.first, arrangement.second)} />
        </SecondHalf>
      ) : null}
      {arrangement.kind === "monitor" ? (
        <View style={StyleSheet.absoluteFill}>
          <Monitor
            top={arrangement.top}
            bottom={arrangement.bottom}
            division={arrangement.division}
            onReply={(hostId, sessionId) =>
              navigation.push({ screen: "thread", hostId, sessionId })
            }
          />
        </View>
      ) : null}
    </View>
  );
};

export const DuoShell = ({ children }: { readonly children: ReactNode }) => {
  const styles = useStyles();
  const { posture, ready, occlusions, observe } = usePosture();
  const { leads, announce } = useLeads();

  // The first screen waits (up to 1 s) for the window's metrics, so a Duo opens unfolded.
  return (
    <View style={styles.fill}>
      <LayoutMetricsObserver onChange={observe} />
      <OcclusionsContext.Provider value={occlusions}>
        <LeadsContext.Provider value={announce}>
          {ready ? (
            <Arranged posture={posture} leads={leads}>
              {children}
            </Arranged>
          ) : null}
        </LeadsContext.Provider>
      </OcclusionsContext.Provider>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  fill: { flex: 1, backgroundColor: colours.ground },
  second: { backgroundColor: colours.panel },
  aside: { flex: 1, justifyContent: "center", padding: 40, backgroundColor: colours.panel },
  asideBeside: { borderLeftWidth: 1, borderLeftColor: colours.hairline },
  asideBelow: { borderTopWidth: 1, borderTopColor: colours.hairline },
  asideText: { ...mobileType.callout, color: colours.textSubtle, textAlign: "center" },
}));
