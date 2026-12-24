/**
 * A new agent session (Paper MR-4a–4d; the Desktop App's New session page): over the horizon, the
 * kicker, "What should happen next?", where it runs, the composer with its Harness · Model and
 * permission chips, then the Harness cards and Fork a turn. Keyboard up, all but the composer collapse (MR-4c).
 */
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, Text, View } from "react-native";
import { BackButton } from "../diff/chrome.tsx";
import { PaneSafeArea } from "../duo/PaneSafeArea.tsx";
import { Horizon } from "../horizon";
import { useKeyboard } from "./useKeyboard.ts";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { Composer } from "../thread/Composer.tsx";
import { StartView } from "./startView.ts";
import { StartChips } from "./StartChips.tsx";
import { Blocker } from "./Blocker.tsx";
import { HarnessChoice } from "./HarnessChoice.tsx";
import { forksToWorktree, ForkView } from "./forkSource.ts";
import { type NewSession, type NewSessionInput, useNewSession } from "./useNewSession.ts";
import { CompactTitle, type Where, WhereLine } from "./WhereLine.tsx";
import { WorkspaceSheet } from "./WorkspaceSheet.tsx";
import { cardColumns } from "./cards.ts";

export interface NewSessionScreenProps extends NewSessionInput {
  readonly onBack: () => void;
  /** The field takes focus on open, the keyboard up. */
  readonly autoFocus?: boolean;
}

const PLACEHOLDER = "Describe the change";

const Heading = ({
  where,
  onPlace,
}: {
  readonly where: Where;
  readonly onPlace: (() => void) | undefined;
}) => {
  const styles = useStyles();

  return (
    <View style={styles.heading}>
      <Text style={styles.kicker} maxFontSizeMultiplier={CONTENT_TEXT_SCALE}>
        {where.workspace === null ? "New session" : `New session · ${where.workspace.name}`}
      </Text>
      <Text
        style={styles.prompt}
        accessibilityRole="header"
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        What should happen next?
      </Text>
      <WhereLine where={where} onPress={onPlace} />
    </View>
  );
};

/** Under the composer: why the start mode or the send isn't what was asked for. */
const Notes = ({ session }: { readonly session: NewSession }) => {
  const styles = useStyles();

  // A fork keeps its session's mode, so nothing about the chip's applies.
  const forking = !ForkView.$is("Off")(session.fork.view);

  const lines = [forking ? null : session.permission.note].filter(
    (line): line is string => line !== null
  );

  return lines.map((line) => (
    <Text key={line} style={styles.note} testID="permission-note">
      {line}
    </Text>
  ));
};

/** A fork's place is the Daemon's rule, not a choice, so the sheet leaves New worktree out. */
const worktreeOf = ({
  workspace,
  worktreeCaption,
  newWorktree,
  setNewWorktree,
  fork,
}: NewSession) =>
  workspace === null || worktreeCaption === null || !ForkView.$is("Off")(fork.view)
    ? null
    : {
        on: newWorktree,
        caption: worktreeCaption,
        enabled: workspace.isGitRepo,
        onChange: setNewWorktree,
      };

export const NewSessionScreen = ({ onBack, autoFocus, ...input }: NewSessionScreenProps) => {
  const styles = useStyles();
  const session = useNewSession(input);
  const [placing, setPlacing] = useState(false);
  const [width, setWidth] = useState<number | null>(null);
  const typing = useKeyboard(true).height > 0;
  const columns = cardColumns(width);
  const { workspace } = session;
  const forking = !ForkView.$is("Off")(session.fork.view);

  const where: Where = {
    host: session.host,
    workspace,
    newWorktree: forking
      ? forksToWorktree(session.fork.view, workspace?.isGitRepo ?? false)
      : session.newWorktree,
  };

  const place = session.busy ? undefined : () => setPlacing(true);

  const editable =
    !StartView.$is("NotReady")(session.view) && !StartView.$is("CheckFailed")(session.view);

  return (
    <View style={styles.screen}>
      {typing ? null : <Horizon />}
      <PaneSafeArea style={styles.fill}>
        <KeyboardAvoidingView style={styles.fill} behavior="padding">
          <View style={styles.bar}>
            <BackButton onPress={onBack} size={44} />
            {typing ? (
              <>
                <CompactTitle where={where} onPress={place} />
                <View style={styles.barBalance} />
              </>
            ) : null}
          </View>
          <ScrollView
            style={styles.fill}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
            contentContainerStyle={[styles.scroll, typing ? styles.atFoot : null]}
          >
            <View
              style={styles.column}
              onLayout={({ nativeEvent }) => setWidth(nativeEvent.layout.width)}
            >
              {typing ? null : <Heading where={where} onPlace={place} />}
              <Composer
                mode={editable ? { kind: "send" } : { kind: "blocked", reason: PLACEHOLDER }}
                text={session.draft.text}
                harness={session.choice.harness ?? "claude"}
                model={null}
                workingSince={null}
                draftStatus={null}
                error={session.error}
                control={<StartChips session={session} wide={columns === 2} />}
                placeholder={PLACEHOLDER}
                unstarted
                autoFocus={editable && autoFocus === true}
                canSend={session.why === null}
                sendsEmpty={forking}
                onChange={session.draft.setText}
                attach={session.attachments.input}
                attaching={session.attachments.staging}
                voice={session.voice}
                onSend={() => void session.send()}
                onQueue={() => undefined}
                onStop={() => undefined}
              />
              <Notes session={session} />
              <Blocker
                blocker={session.blocker}
                typing={typing}
                onCheckAgain={session.choice.refresh}
                onPlace={() => place?.()}
              />
              {typing ? null : <HarnessChoice session={session} columns={columns} />}
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
      </PaneSafeArea>
      <WorkspaceSheet
        open={placing}
        onClose={() => setPlacing(false)}
        hosts={input.hosts}
        target={session.target}
        onPick={session.pick}
        recents={session.recents}
        worktree={worktreeOf(session)}
      />
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  screen: { flex: 1, backgroundColor: colours.ground },
  fill: { flex: 1 },
  bar: {
    flexDirection: "row",
    alignItems: "center",
    gap: 12,
    paddingTop: 4,
    paddingBottom: 8,
    paddingHorizontal: 16,
  },
  // Keeps the compact title centred against the back button.
  barBalance: { width: 44 },
  scroll: { flexGrow: 1, paddingHorizontal: 16, paddingBottom: 24 },
  atFoot: { justifyContent: "flex-end", paddingBottom: 8 },
  column: { width: "100%", maxWidth: 640, alignSelf: "center", gap: 14 },
  heading: { gap: 8, paddingTop: 8, paddingBottom: 8 },
  kicker: { ...mobileType.callout, fontWeight: "500", color: colours.starlightText },
  prompt: {
    ...mobileType.largeTitle,
    fontSize: 28,
    lineHeight: 34,
    color: colours.textStrong,
  },
  note: { ...mobileType.footnote, color: colours.textSubtle, marginHorizontal: 12, marginTop: -6 },
}));
