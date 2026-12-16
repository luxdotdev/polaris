/**
 * Home's Shared with you (DESIGN.md "Shared Sessions", SS4 on the phone): each unanswered Invite
 * with Open and Decline, then the sessions others shared, grouped by owner with their role and
 * the Host's state while it's away. Nothing shows until something is shared (rule/solo-is-unchanged).
 */
import { mobileType } from "@polaris/ui/tokens";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { Pressable, Text, View } from "react-native";
import type { HostConnection } from "../runtime/hostConnection.ts";
import { useHostRegistry } from "../runtime/hosts.tsx";
import { themedStyles } from "../theme/index.ts";
import { CHROME_TEXT_SCALE, CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { type AwayState, awayLabel, isAwayState } from "../home/model/away.ts";
import { type Matcher, searchShared } from "../home/model/search.ts";
import {
  answerInvite,
  inviteAnswerable,
  InviteView,
  inviteViewOf,
  useInviteAnswer,
} from "./inviteAnswer.ts";
import { type InviteRow, inviteRows, type SharedRow, sharedGroups } from "./invites.ts";
import { useShared } from "./SharedProvider.tsx";
import { SectionHeader } from "../typography/SectionHeader.tsx";

const InviteCard = ({
  row,
  onOpen,
}: {
  readonly row: InviteRow;
  readonly onOpen: (hostKey: string, sessionId: string) => void;
}) => {
  const styles = useStyles();
  const shared = useShared();
  const view = inviteViewOf(useInviteAnswer(row.key));
  const answerable = inviteAnswerable(view);
  const isSession = row.invite.share.kind === "session";

  const open = async () => {
    const outcome = await answerInvite(row.key, "open", () => shared.accept(row));

    if (outcome !== null && !("failure" in outcome) && isSession)
      onOpen(outcome.hostKey, row.invite.share.id);
  };

  const decline = () =>
    answerInvite(row.key, "decline", async () => {
      const failure = await shared.decline(row);

      return failure === null ? {} : { failure };
    });

  return (
    <View style={styles.well}>
      <Text style={styles.title} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {`${row.owner} shared `}
        <Text style={styles.italic}>{row.title}</Text>
        {" with you"}
      </Text>
      <Text style={styles.meta} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {[row.role, row.through, row.credit].filter((part) => part !== null).join(" · ")}
      </Text>
      {InviteView.$is("Failed")(view) ? (
        <Text style={styles.meta} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
          {view.failure}
        </Text>
      ) : null}
      <View style={styles.actions}>
        <Pressable
          accessibilityRole="button"
          disabled={!answerable}
          onPress={() => void open()}
          style={({ pressed }) => [styles.button, styles.primary, pressed && styles.pressed]}
        >
          <Text style={styles.primaryText} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
            {InviteView.$is("Opening")(view) ? "Opening…" : "Open"}
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          disabled={!answerable}
          onPress={() => void decline()}
          style={({ pressed }) => [styles.button, pressed && styles.pressed]}
        >
          <Text style={styles.buttonText} maxFontSizeMultiplier={CHROME_TEXT_SCALE}>
            Decline
          </Text>
        </Pressable>
      </View>
    </View>
  );
};

const SharedSessionRow = ({
  row,
  onOpen,
}: {
  readonly row: SharedRow;
  readonly onOpen: (hostKey: string, sessionId: string) => void;
}) => {
  const styles = useStyles();

  const line = [
    row.role,
    row.away === null ? null : awayLabel(row.away, null),
    row.opens ? null : "Opens in the desktop app",
    row.through,
  ]
    .filter((part) => part !== null)
    .join(" · ");

  return (
    <Pressable
      accessibilityRole="button"
      disabled={!row.opens}
      onPress={() => onOpen(row.hostKey, row.share.share.id)}
      style={({ pressed }) => [styles.well, pressed && styles.pressed]}
    >
      <Text style={styles.title} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {row.title}
      </Text>
      <Text style={styles.meta} numberOfLines={1} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {line}
      </Text>
    </Pressable>
  );
};

/** Under Home's own sessions; opens a shared session's thread by its Host's Share key. */
/** The shared Hosts that can't be reached now, kept current as each connection's status changes. */
const useAwayHosts = (connections: ReadonlyArray<HostConnection>) => {
  const subscribe = useCallback(
    (listener: () => void) => {
      const stops = connections.map((connection) => connection.subscribe(listener));

      return () => stops.forEach((stop) => stop());
    },
    [connections]
  );

  const down = useSyncExternalStore(subscribe, () =>
    connections
      .flatMap((c) => {
        const { state, attempt } = c.status();

        return state !== "connected" && attempt > 0 ? [`${c.hostId}\t${state}`] : [];
      })
      .join("\n")
  );

  return useMemo(() => {
    const states = new Map<string, AwayState>();

    for (const line of down.split("\n")) {
      const [hostKey = "", state] = line.split("\t");

      if (isAwayState(state)) states.set(hostKey, state);
    }

    return (hostKey: string) => states.get(hostKey) ?? null;
  }, [down]);
};

export const SharedWithYou = ({
  onOpen,
  matches = null,
}: {
  readonly onOpen: (hostKey: string, sessionId: string) => void;
  /** Sessions' search: only the rows it keeps are shown. */
  readonly matches?: Matcher | null;
}) => {
  const styles = useStyles();
  const shared = useShared();
  const { shared: connections } = useHostRegistry();

  const awayOf = useAwayHosts(connections);

  const { invites, groups } = searchShared(
    inviteRows(shared.accounts, shared.invites),
    sharedGroups(shared.accepted, shared.accounts, awayOf),
    matches
  );

  if (invites.length === 0 && groups.length === 0) return null;

  return (
    <View style={styles.section}>
      <SectionHeader style={styles.kicker}>Shared with you</SectionHeader>
      {invites.map((row) => (
        <InviteCard key={row.key} row={row} onOpen={onOpen} />
      ))}
      {groups.map((group) => (
        <View key={group.key} style={styles.group}>
          <Text style={styles.owner} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
            {group.owner}
          </Text>
          {group.rows.map((row) => (
            <SharedSessionRow key={row.share.inviteId} row={row} onOpen={onOpen} />
          ))}
        </View>
      ))}
    </View>
  );
};

const useStyles = themedStyles((c) => ({
  section: { gap: 6, paddingTop: 16 },
  kicker: { paddingHorizontal: 8, paddingBottom: 2 },
  group: { gap: 6 },
  owner: { ...mobileType.section, color: c.textDefault, paddingHorizontal: 8, paddingTop: 6 },
  well: {
    backgroundColor: c.panel,
    borderColor: c.hairline,
    borderWidth: 1,
    borderRadius: 14,
    paddingVertical: 12,
    paddingHorizontal: 14,
    gap: 4,
  },
  pressed: { backgroundColor: c.raised },
  title: { ...mobileType.heading, color: c.textStrong },
  italic: { fontStyle: "italic" },
  meta: { ...mobileType.footnote, color: c.textSubtle },
  actions: { flexDirection: "row", gap: 8, paddingTop: 6 },
  button: {
    height: 34,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: c.hairline,
    justifyContent: "center",
  },
  primary: { backgroundColor: c.starlightText, borderColor: c.starlightText },
  buttonText: { ...mobileType.label, color: c.textDefault },
  primaryText: { ...mobileType.label, color: c.ground },
}));
