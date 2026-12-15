/**
 * A new agent session (Paper MR-4a–4d; the Desktop App's New session page): over the horizon, the
 * kicker, "What should happen next?", where it runs, the composer with its Harness · Model and
 * permission chips, then the Harness cards. Keyboard up, all but the composer collapse (MR-4c).
 */
import { mobileType } from "@polaris/ui/tokens";
import { useState } from "react";
import { KeyboardAvoidingView, ScrollView, Text, View } from "react-native";
import { ModelChip, QuietChip } from "../composer/ControlRow.tsx";
import { ModelSheet } from "../composer/ModelSheet.tsx";
import { PermissionChip } from "../composer/PermissionChip.tsx";
import { BackButton } from "../diff/chrome.tsx";
import { PaneSafeArea } from "../duo/PaneSafeArea.tsx";
import { Horizon } from "../horizon";
import { useKeyboard } from "../sheet/useKeyboard.ts";
import { themedStyles } from "../theme/index.ts";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { Composer } from "../thread/Composer.tsx";
import { harnessName } from "../thread/labels.ts";
import { Blocker } from "./Blocker.tsx";
import { HarnessChoice } from "./HarnessChoice.tsx";
import { permissionChipProps } from "./permissionChoice.ts";
import { type NewSession, type NewSessionInput, useNewSession } from "./useNewSession.ts";
import { useStartSheet } from "./useStartSheet.ts";
import { CompactTitle, type Where, WhereLine } from "./WhereLine.tsx";
import { WorkspaceSheet } from "./WorkspaceSheet.tsx";
import { cardColumns } from "./cards.ts";

export interface NewSessionScreenProps extends NewSessionInput {
  readonly onBack: () => void;
  /** The field takes focus on open, the keyboard up. */
  readonly autoFocus?: boolean;
}

const PLACEHOLDER = "Describe the change";

/** The model chip ("Claude Code · Opus 5.5" when wide) and the permission chip beside it. */
const StartChips = ({
  session,
  wide,
}: {
  readonly session: NewSession;
  readonly wide: boolean;
}) => {
  const sheet = useStartSheet(session.choice, session.permission);

  if (sheet === null)
    return (
      <QuietChip
        label={
          session.choice.load.kind === "loading" && session.host !== null
            ? "Checking…"
            : "No harness"
        }
      />
    );

  return (
    <>
      <ModelChip
        harness={sheet.harness}
        celestial={null}
        label={wide ? `${harnessName(sheet.harness)} · ${sheet.label}` : sheet.label}
        working={false}
        onPress={() => sheet.setOpen(true)}
      />
      <ModelSheet input={sheet} />
      <PermissionChip {...permissionChipProps(session.permission)} />
    </>
  );
};

const Heading = ({ where, onPlace }: { readonly where: Where; readonly onPlace: () => void }) => {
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
  const lines = [session.permission.note].filter((line): line is string => line !== null);

  return lines.map((line) => (
    <Text key={line} style={styles.note} testID="permission-note">
      {line}
    </Text>
  ));
};

export const NewSessionScreen = ({ onBack, autoFocus, ...input }: NewSessionScreenProps) => {
  const styles = useStyles();
  const session = useNewSession(input);
  const [placing, setPlacing] = useState(false);
  const [width, setWidth] = useState<number | null>(null);
  const typing = useKeyboard(true).height > 0;
  const columns = cardColumns(width);
  const { workspace } = session;
  const where: Where = { host: session.host, workspace, newWorktree: session.newWorktree };
  const ready = session.choice.load.kind !== "loaded" || session.choice.harness !== null;
  const place = () => setPlacing(true);

  return (
    <View style={styles.screen}>
      {typing ? null : <Horizon />}
      <PaneSafeArea style={styles.fill}>
        <KeyboardAvoidingView style={styles.fill} behavior="padding">
          <View style={styles.bar}>
            <BackButton onPress={onBack} size={44} />
            {typing ? <CompactTitle where={where} onPress={place} /> : null}
            {typing ? <View style={styles.barBalance} /> : null}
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
                mode={ready ? { kind: "send" } : { kind: "blocked", reason: PLACEHOLDER }}
                text={session.draft.text}
                harness={session.choice.harness ?? "claude"}
                model={null}
                workingSince={null}
                draftStatus={null}
                error={session.error}
                control={<StartChips session={session} wide={columns === 2} />}
                placeholder={PLACEHOLDER}
                unstarted
                autoFocus={autoFocus === true}
                canSend={session.why === null && !session.busy}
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
                onPlace={place}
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
        worktree={
          workspace === null || session.worktreeCaption === null
            ? null
            : {
                on: session.newWorktree,
                caption: session.worktreeCaption,
                enabled: workspace.isGitRepo,
                onChange: session.setNewWorktree,
              }
        }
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
