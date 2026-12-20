/**
 * Review's foot (Paper MX-N): Send back and Accept in one floating pill over a fade to the ground.
 * Accept keeps a ◆ count of open Criticals (at accessibility sizes it drops the turn number, so the
 * count still fits) and goes through MX-T's confirmation (P3's accept);
 * Send back opens a one-line reply first, so the agent session gets the user's words as its next Turn.
 */
import { mobileType } from "@polaris/ui/tokens";
import { Pressable, StyleSheet, Text, TextInput, useWindowDimensions, View } from "react-native";
import Svg, { Defs, LinearGradient, Rect, Stop } from "react-native-svg";
import { themedStyles, useTheme } from "../theme/index.ts";
import { ACCESSIBILITY_SCALE, CONTROL_TEXT_SCALE } from "../theme/textScale.ts";
import { AcceptChip, canAccept } from "./accept/index.ts";
import { acceptLabel, actionBarBanner } from "./copy.ts";
import type { AcceptState } from "./model.ts";
import { type ReplyAction, ReplyView } from "./reply.ts";

export interface ActionBarProps {
  readonly accept: AcceptState;
  readonly turnNumber: number;
  /** Open Critical findings, for Accept's ◆ count. */
  readonly criticals: number;
  readonly bottomInset: number;
  /** The safe area's sides, which the bar stands between (cover display in landscape). */
  readonly sideInsets?: { readonly left: number; readonly right: number } | undefined;
  readonly notice: string | null;
  readonly reply: ReplyView;
  readonly onAccept: () => void;
  readonly onReply: (action: ReplyAction) => void;
}

const Fade = ({ ground }: { readonly ground: string }) => (
  <Svg style={StyleSheet.absoluteFill} preserveAspectRatio="none">
    <Defs>
      <LinearGradient id="bar-fade" x1="0" y1="0" x2="0" y2="1">
        <Stop offset="0" stopColor={ground} stopOpacity={0} />
        <Stop offset="0.28" stopColor={ground} stopOpacity={0.9} />
        <Stop offset="1" stopColor={ground} stopOpacity={1} />
      </LinearGradient>
    </Defs>
    <Rect width="100%" height="100%" fill="url(#bar-fade)" />
  </Svg>
);

interface ReplyFieldProps {
  readonly text: string;
  /** Null while it's in flight: the field and its buttons wait for the Host's answer. */
  readonly canSend: boolean | null;
  readonly onReply: (action: ReplyAction) => void;
}

const ReplyField = ({ text, canSend, onReply }: ReplyFieldProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const ready = canSend === true;
  const send = () => ready && onReply({ type: "send" });

  return (
    <View style={styles.reply}>
      <TextInput
        maxFontSizeMultiplier={CONTROL_TEXT_SCALE}
        style={styles.input}
        value={text}
        editable={canSend !== null}
        onChangeText={(next) => onReply({ type: "edit", text: next })}
        placeholder="What should change?"
        placeholderTextColor={colours.textSubtle}
        autoFocus
        returnKeyType="send"
        onSubmitEditing={send}
      />
      {canSend === null ? null : (
        <Pressable
          accessibilityRole="button"
          style={styles.ghost}
          onPress={() => onReply({ type: "cancel" })}
        >
          <Text maxFontSizeMultiplier={CONTROL_TEXT_SCALE} style={styles.ghostText}>
            Cancel
          </Text>
        </Pressable>
      )}
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ disabled: !ready, busy: canSend === null }}
        disabled={!ready}
        style={[styles.send, !ready && styles.sendOff]}
        onPress={send}
      >
        <Text
          maxFontSizeMultiplier={CONTROL_TEXT_SCALE}
          style={[styles.sendText, !ready && styles.sendTextOff]}
        >
          {canSend === null ? "Sending…" : "Send"}
        </Text>
      </Pressable>
    </View>
  );
};

/** The reply field for the bar's reply view; nothing while it's closed. */
const Reply = ({
  reply,
  onReply,
}: {
  readonly reply: ReplyView;
  readonly onReply: (action: ReplyAction) => void;
}) =>
  ReplyView.$match(reply, {
    Closed: () => null,
    Typing: ({ text, canSend }) => <ReplyField text={text} canSend={canSend} onReply={onReply} />,
    Sending: ({ text }) => <ReplyField text={text} canSend={null} onReply={onReply} />,
    Failed: ({ text }) => <ReplyField text={text} canSend={text.trim() !== ""} onReply={onReply} />,
  });

export const ActionBar = (props: ActionBarProps) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const enabled = canAccept(props.accept);
  const large = useWindowDimensions().fontScale >= ACCESSIBILITY_SCALE;
  const banner = actionBarBanner(props.notice, props.accept, props.reply);
  const canOpen = ReplyView.$is("Closed")(props.reply) && props.reply.canOpen;

  return (
    <View
      style={[
        styles.bar,
        {
          left: props.sideInsets?.left ?? 0,
          right: props.sideInsets?.right ?? 0,
          paddingBottom: Math.max(props.bottomInset, 12),
        },
      ]}
    >
      <Fade ground={colours.ground} />
      {banner === null ? null : (
        <Text
          maxFontSizeMultiplier={CONTROL_TEXT_SCALE}
          style={banner.tone === "error" ? styles.notice : styles.status}
        >
          {banner.text}
        </Text>
      )}
      <Reply reply={props.reply} onReply={props.onReply} />
      <View style={styles.pill}>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !canOpen }}
          disabled={!canOpen}
          style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}
          onPress={() => props.onReply({ type: "open" })}
        >
          <Text
            maxFontSizeMultiplier={CONTROL_TEXT_SCALE}
            style={[styles.secondaryText, !canOpen && styles.secondaryTextOff]}
          >
            Send back
          </Text>
        </Pressable>
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ disabled: !enabled }}
          disabled={!enabled}
          style={({ pressed }) => [
            styles.accept,
            enabled ? styles.acceptOn : styles.acceptOff,
            pressed && styles.pressed,
          ]}
          onPress={props.onAccept}
        >
          <Text
            maxFontSizeMultiplier={CONTROL_TEXT_SCALE}
            numberOfLines={1}
            style={[styles.acceptText, enabled ? styles.acceptTextOn : styles.acceptTextOff]}
          >
            {acceptLabel(props.accept, props.turnNumber, !large)}
          </Text>
          {enabled ? <AcceptChip count={props.criticals} inverted /> : null}
        </Pressable>
      </View>
    </View>
  );
};

const useStyles = themedStyles((colours) => ({
  bar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    gap: 10,
    paddingTop: 24,
    paddingHorizontal: 12,
  },
  notice: { ...mobileType.footnote, color: colours.failedText, paddingHorizontal: 8 },
  status: { ...mobileType.footnote, color: colours.textSubtle, paddingHorizontal: 8 },
  pill: {
    flexDirection: "row",
    gap: 8,
    padding: 6,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colours.hairline,
    backgroundColor: colours.panel,
  },
  secondary: {
    height: 46,
    paddingHorizontal: 20,
    borderRadius: 999,
    justifyContent: "center",
    backgroundColor: colours.raised,
  },
  secondaryText: { ...mobileType.heading, lineHeight: 20, color: colours.textStrong },
  secondaryTextOff: { color: colours.textSubtle },
  accept: {
    flex: 1,
    height: 46,
    borderRadius: 999,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
    paddingHorizontal: 16,
  },
  acceptOn: { backgroundColor: colours.textStrong },
  acceptOff: { backgroundColor: colours.raised },
  acceptText: { ...mobileType.heading, lineHeight: 20, flexShrink: 1 },
  acceptTextOn: { color: colours.ground },
  acceptTextOff: { color: colours.textSubtle },
  pressed: { transform: [{ scale: 0.97 }] },
  reply: { flexDirection: "row", alignItems: "center", gap: 8 },
  input: {
    ...mobileType.callout,
    flex: 1,
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    color: colours.textDefault,
    backgroundColor: colours.raised,
    borderWidth: 1,
    borderColor: colours.hairline,
  },
  ghost: { height: 40, justifyContent: "center", paddingHorizontal: 4 },
  ghostText: { ...mobileType.subhead, color: colours.textSubtle },
  send: {
    height: 40,
    paddingHorizontal: 14,
    borderRadius: 999,
    justifyContent: "center",
    backgroundColor: colours.textStrong,
  },
  sendOff: { backgroundColor: colours.raised },
  sendText: { ...mobileType.subhead, fontWeight: "500", color: colours.ground },
  sendTextOff: { color: colours.textFaint },
}));
