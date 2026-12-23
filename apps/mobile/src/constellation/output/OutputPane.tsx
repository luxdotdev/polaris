/**
 * An agent session's Output in the second pane of a wide window (CONTEXT.md, Output; MR-3a–3c):
 * tabs Constellation · Changes · Review, Constellation only for a Lead, Navigator or worker.
 * It has no compose button: the thread beside it holds the composer. The pane reads its insets
 * from context, as the thread does.
 */
import { mobileType } from "@polaris/ui/tokens";
import { Option, Schema } from "effect";
import { type ReactNode, useMemo, useState, useSyncExternalStore } from "react";
import { Platform, Pressable, Settings, Text, View } from "react-native";
import { SafeAreaInsetsContext, useSafeAreaInsets } from "react-native-safe-area-context";
import { useHost } from "../../runtime/hosts.tsx";
import { themedStyles } from "../../theme/index.ts";
import { CHROME_TEXT_SCALE } from "../../theme/textScale.ts";
import { ConstellationTab, ConstellationTabView } from "./ConstellationTab.tsx";
import { claimChoices, useKept } from "../../duo/kept.ts";
import { createVerdictOutbox, type VerdictSteps } from "../outbox.ts";
import { paperConstellation } from "./paper.testing.ts";
import { paneVerdictsOf, strayVerdictsOf } from "./verdicts.ts";
import { OutputReview } from "./OutputReview.tsx";
import type { OutputSubject } from "./subject.ts";
import { useOutputSubject } from "./useOutputSubject.ts";

/** `-polarisDevOutput lead|worker`: a development build shows a synthetic constellation here. */
const DEV_OUTPUT =
  __DEV__ && Platform.OS === "ios"
    ? Option.getOrNull(
        Schema.decodeUnknownOption(Schema.Literals(["lead", "worker"]))(
          Settings.get("polarisDevOutput")
        )
      )
    : null;

const devSubject = (role: "lead" | "worker"): OutputSubject => ({
  hostId: "paper",
  constellationId: "paper",
  viewer: { role, sessionId: role === "lead" ? "lead" : "A3-worker", taskId: null },
  leadTitle: "Release train",
  leadSessionId: "lead",
});

/** The synthetic constellation: Accept approves, then telling the lead fails, as when its Host drops. */
const DevConstellation = ({
  role,
  compact,
}: {
  readonly role: "lead" | "worker";
  readonly compact: boolean;
}) => {
  const [start] = useState(Date.now);
  const [approved, setApproved] = useState<ReadonlyArray<string>>([]);

  const source = useMemo(
    () => paperConstellation(start, false, false, { approved }),
    [start, approved]
  );

  const [choices, setChoice] = useKept(claimChoices);
  const [outbox] = useState(createVerdictOutbox);

  useSyncExternalStore(outbox.subscribe, outbox.version);

  const steps = useMemo(
    (): VerdictSteps => ({
      approve: async (input) => setApproved((ids) => [...ids, input.attemptId]),
      tell: () => Promise.reject(new Error("the lead's host didn't answer")),
    }),
    []
  );

  return (
    <ConstellationTabView
      source={source}
      subject={devSubject(role)}
      compact={compact}
      verdicts={{
        forRow: paneVerdictsOf(outbox, steps, "paper", (row) => row.id, choices, setChoice),
        undelivered: strayVerdictsOf(outbox, steps, "paper"),
      }}
      onAnswer={null}
      onOpenLead={null}
      onOpenSession={null}
    />
  );
};

export type OutputTab = "constellation" | "changes" | "review";

const LABEL: Readonly<Record<OutputTab, string>> = {
  constellation: "Constellation",
  changes: "Changes",
  review: "Review",
};

/** The tab shown: the chosen one if this session has it, else Constellation first. */
export const shownTab = (chosen: OutputTab | null, hasConstellation: boolean): OutputTab => {
  if (chosen === "constellation" && !hasConstellation) return "changes";

  return chosen ?? (hasConstellation ? "constellation" : "changes");
};

const Tabs = ({
  tabs,
  shown,
  onTab,
}: {
  readonly tabs: ReadonlyArray<OutputTab>;
  readonly shown: OutputTab;
  readonly onTab: (tab: OutputTab) => void;
}) => {
  const styles = useStyles();

  return (
    <View style={styles.tabs} accessibilityRole="tablist">
      {tabs.map((tab) => (
        <Pressable
          key={tab}
          accessibilityRole="tab"
          accessibilityState={{ selected: tab === shown }}
          onPress={() => onTab(tab)}
          style={[styles.tab, tab === shown && styles.tabOn]}
        >
          <Text
            maxFontSizeMultiplier={CHROME_TEXT_SCALE}
            style={[styles.tabText, tab === shown && styles.tabTextOn]}
          >
            {LABEL[tab]}
          </Text>
        </Pressable>
      ))}
    </View>
  );
};

export interface OutputPaneProps {
  readonly hostId: string;
  readonly sessionId: string;
  readonly tab: OutputTab | null;
  readonly onTab: (tab: OutputTab) => void;
  /** Stacked under the thread (a tall window): a short pane moves state words below titles and drops "led by". */
  readonly compact: boolean;
  /** The Changes tab: what the thread focuses (`ContextPane`). */
  readonly changes: ReactNode;
  /** Opens an agent session's thread on its Host: the Lead's may be on another Host. */
  readonly onOpenSession: (hostId: string, sessionId: string) => void;
}

export const OutputPane = (props: OutputPaneProps) => {
  const styles = useStyles();
  const insets = useSafeAreaInsets();
  const live = useOutputSubject(props.hostId, props.sessionId);
  const subject = DEV_OUTPUT === null ? live : devSubject(DEV_OUTPUT);
  const connection = useHost(subject?.hostId ?? props.hostId);
  const shown = shownTab(props.tab, subject !== null);

  const tabs: ReadonlyArray<OutputTab> =
    subject === null ? ["changes", "review"] : ["constellation", "changes", "review"];

  // The review draws to the pane's edges and keeps clear of them itself; the other tabs are padded.
  const clear = { paddingLeft: insets.left, paddingRight: insets.right };

  return (
    <View style={[styles.pane, shown === "review" && styles.reviewing, { paddingTop: insets.top }]}>
      <View style={clear}>
        <View style={styles.bar}>
          <Tabs tabs={tabs} shown={shown} onTab={props.onTab} />
        </View>
      </View>
      <View
        style={[styles.fill, shown === "review" ? null : [clear, { paddingBottom: insets.bottom }]]}
      >
        {shown === "constellation" && DEV_OUTPUT !== null ? (
          <DevConstellation role={DEV_OUTPUT} compact={props.compact} />
        ) : null}
        {shown === "constellation" && DEV_OUTPUT === null && subject !== null ? (
          <ConstellationTab
            key={`${subject.hostId}/${subject.constellationId}/${subject.viewer.sessionId}`}
            connection={connection}
            subject={subject}
            compact={props.compact}
            onOpenLead={
              subject.leadSessionId === ""
                ? null
                : () => props.onOpenSession(subject.hostId, subject.leadSessionId)
            }
            onOpenSession={props.onOpenSession}
          />
        ) : null}
        {shown === "changes" ? props.changes : null}
        {shown === "review" ? (
          <SafeAreaInsetsContext.Provider value={{ ...insets, top: 0 }}>
            <OutputReview hostId={props.hostId} sessionId={props.sessionId} />
          </SafeAreaInsetsContext.Provider>
        ) : null}
      </View>
    </View>
  );
};

const useStyles = themedStyles((c) => ({
  pane: { flex: 1 },
  // Review stands on the ground: the tabs above it join it, edged off the thread as Changes is.
  reviewing: { backgroundColor: c.ground, borderLeftWidth: 1, borderLeftColor: c.hairline },
  fill: { flex: 1 },
  bar: { paddingHorizontal: 16, paddingTop: 10, paddingBottom: 12 },
  tabs: {
    flexDirection: "row",
    alignSelf: "flex-start",
    padding: 3,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: c.hairline,
    backgroundColor: c.raised,
  },
  tab: { minHeight: 36, paddingHorizontal: 14, borderRadius: 18, justifyContent: "center" },
  tabOn: { backgroundColor: c.fillSelected },
  tabText: { ...mobileType.callout, color: c.textSubtle },
  tabTextOn: { color: c.textStrong },
}));
