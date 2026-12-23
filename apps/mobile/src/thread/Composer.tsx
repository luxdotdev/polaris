/**
 * The composer (Paper MX-E): suggested chips above it; inside, the floating notice strip, the
 * field, and one row of the model chip (its sheet holds harness, model, effort and permissions),
 * the Subagents' moons, the context ring, attach, mic, and Send, or Stop while a Turn works;
 * Queue sits in the strip's Working row, never in the control row (ENG-557).
 */
import type { CelestialBody, ContextUsage, HarnessKind, Subagent } from "@polaris/protocol";
import type { DraftStatus } from "@polaris/client/continuity";
import { mobileType } from "@polaris/ui/tokens";
import { type ReactNode, useEffect, useRef, useState } from "react";
import {
  AccessibilityInfo,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  useWindowDimensions,
  View,
} from "react-native";
import { ContextRing, ModelChip, SendButton, SubagentMoons } from "../composer/ControlRow.tsx";
import { Celestial, sessionCelestial } from "../celestial";
import {
  contextRing,
  fitControlRow,
  moonsOf,
  type RowFit,
  type RowParts,
  sendPress,
} from "../composer/controlRow.ts";
import {
  AttachButton,
  type AttachInput,
  AttachmentChips,
  MicButton,
  type VoiceInput,
} from "../composer/controls.tsx";
import { ModelSheet } from "../composer/ModelSheet.tsx";
import {
  type ModelSheetContext,
  type ModelSheetInput,
  useModelSheet,
} from "../composer/useModelSheet.ts";
import { usePastedImages } from "../composer/usePastedImages.ts";
import { haptics } from "../motion";
import { useSheetOpen } from "../sheet/useSheetOpen.ts";
import { useTheme } from "../theme";
import { CONTENT_TEXT_SCALE } from "../theme/textScale.ts";
import { type ComposerMode, composerRests, placeholderFor, sendControl } from "./composer.ts";
import { PendingRequests, type PendingRequestsProps } from "./PendingRequests.tsx";
import { Diamond } from "./Row.tsx";
import { replyAnnouncement } from "./suggestedReply.ts";
import type { Suggestion } from "./suggestions.ts";

/** A reply longer than this is cut on its chip; the field shows it whole before it is sent. */
const REPLY_LINES = 6;

/** Takes a 34 pt chip to a 44 pt target; the gap between chips is 8, so sides get less. */
const CHIP_SLOP = { top: 5, bottom: 5, left: 4, right: 4 };

export const Suggestions = ({
  items,
  onPick,
}: {
  readonly items: ReadonlyArray<Suggestion>;
  readonly onPick: (item: Suggestion) => void;
}) => {
  const { colours } = useTheme();
  const reply = items.find((item) => item.kind === "reply")?.label ?? null;

  useEffect(() => {
    if (reply !== null) AccessibilityInfo.announceForAccessibility(replyAnnouncement(reply));
  }, [reply]);

  return items.length === 0 ? null : (
    <View style={styles.suggested}>
      <Text
        style={[styles.suggestedLabel, { color: colours.textSubtle }]}
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      >
        Suggested
      </Text>
      <View style={styles.chips}>
        {items.map((item) => (
          <Pressable
            key={item.kind}
            style={[styles.chip, { borderColor: colours.hairline }]}
            onPress={() => onPick(item)}
            hitSlop={CHIP_SLOP}
            accessibilityRole="button"
            accessibilityLabel={item.kind === "reply" ? replyAnnouncement(item.label) : item.label}
            accessibilityHint={
              item.kind === "reply" ? "Puts it in the message for you to send" : undefined
            }
          >
            {item.kind === "fix" ? <Diamond /> : null}
            <Text
              style={[styles.chipLabel, { color: colours.textDefault }]}
              numberOfLines={item.kind === "reply" ? REPLY_LINES : undefined}
              maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
            >
              {item.label}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
};

export interface ComposerProps {
  readonly mode: ComposerMode;
  readonly text: string;
  readonly harness: HarnessKind;
  readonly model: string | null;
  readonly celestial?: CelestialBody | null | undefined;
  /** When the Turn in flight started; null when none is working. */
  readonly workingSince: string | null;
  /** While the Host is away, when its state was last known ("11:42"). */
  readonly asOf?: string | null;
  /** False the moment the Host's connection drops, before `asOf`'s grace: Stop can't reach it. */
  readonly live?: boolean;
  readonly draftStatus: DraftStatus | null;
  readonly error: string | null;
  /** The session's open requests, for the notice strip; null shows none. */
  readonly requests?: PendingRequestsProps | null;
  readonly subagents?: ReadonlyArray<Subagent>;
  readonly contextUsage?: ContextUsage | null;
  /** What the model sheet changes; null leaves the chip a label. */
  readonly sheet?: ModelSheetContext | null;
  /** Attach, where the Host stages attachments; null hides it. */
  readonly attach?: AttachInput | null;
  /** Attachments are still on their way: Send waits for them. */
  readonly attaching?: boolean;
  /** The mic, where the Host transcribes voice; null hides it. */
  readonly voice?: VoiceInput | null;
  /** Over the field: a new session's place line (MX-AO). */
  readonly head?: ReactNode;
  /** In the model chip's place: a new session's own chip and sheet. */
  readonly control?: ReactNode;
  /** The field's placeholder, when the mode's own doesn't fit. */
  readonly placeholder?: string;
  /** A session not started yet: there is no context to ring. */
  readonly unstarted?: boolean;
  /** False keeps Send off though there is text: a new session with nowhere to start yet. */
  readonly canSend?: boolean;
  /** Send is on without text: a fork may start without a prompt. */
  readonly sendsEmpty?: boolean;
  readonly autoFocus?: boolean;
  /** Folded landscape (MR-1c): rest on one line until the field has focus. */
  readonly oneLine?: boolean;
  readonly onChange: (text: string) => void;
  readonly onSend: () => void;
  readonly onQueue: () => void;
  readonly onStop: () => void;
}

/** What's said over the field: an error, a dictation or attach problem, or a draft not saved. */
const noticeOf = (
  props: ComposerProps,
  sendNotice: string | null
): { text: string; failed: boolean } | null => {
  if (props.error !== null) return { text: props.error, failed: true };

  if (sendNotice !== null) return { text: sendNotice, failed: false };
  const failure = props.voice?.failure ?? null;

  if (failure !== null) return { text: failure, failed: true };
  const caption = props.attach?.caption ?? null;

  if (caption !== null) return { text: caption, failed: false };

  return props.draftStatus === "unsaved" ? { text: "Draft not saved", failed: false } : null;
};

const FieldNotice = ({
  notice,
}: {
  readonly notice: { readonly text: string; readonly failed: boolean } | null;
}) => {
  const { colours } = useTheme();

  return notice === null ? null : (
    <Text
      style={[styles.notice, { color: notice.failed ? colours.failedText : colours.textSubtle }]}
      maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
    >
      {notice.text}
    </Text>
  );
};

/** The ring, attach and the mic, as many as the row has room for. */
const Tools = ({
  fit,
  usage,
  attach,
  voice,
}: {
  readonly fit: RowFit;
  readonly usage: ContextUsage | null;
  readonly attach: AttachInput | null;
  readonly voice: VoiceInput | null;
}) => (
  <>
    {fit.ring ? <ContextRing ring={contextRing(usage)} words={fit.ringWords} /> : null}
    {attach?.pick == null ? null : <AttachButton onPress={attach.pick} compact />}
    {voice === null || !fit.mic ? null : <MicButton voice={voice} large />}
  </>
);

/** The model sheet's state, owned above both layouts so a blur that rests the composer keeps it. */
type Model = ModelSheetInput | null;

/** What tapping the model chip does: opens the sheet while the Host is connected. */
const openSheet = (props: ComposerProps, model: Model): (() => void) | null =>
  model === null || props.sheet?.connection == null ? null : () => model.setOpen(true);

/** The session's model chip, opening its sheet where the Host can change it. */
const SessionChip = ({
  props,
  model,
  working,
}: {
  readonly props: ComposerProps;
  readonly model: Model;
  readonly working: boolean;
}) => (
  <ModelChip
    harness={model?.harness ?? props.harness}
    celestial={props.celestial ?? null}
    label={model?.label ?? props.model ?? "Default"}
    working={working}
    onPress={openSheet(props, model)}
  />
);

/** What the control row has room for, at its measured width and the text size. */
const useRowFit = (parts: RowParts) => {
  const [width, setWidth] = useState<number | null>(null);
  const { fontScale } = useWindowDimensions();

  return [fitControlRow(width, fontScale, parts), setWidth] as const;
};

/** Send or Stop, with Stop deaf for a moment after a send (`sendPress`). */
const useSend = (stop: boolean, props: Pick<ComposerProps, "onSend" | "onStop">) => {
  const sentAt = useRef<number | null>(null);

  return () => {
    const now = Date.now();
    const press = sendPress({ stop, now, sentAt: sentAt.current });

    if (press === "stop") {
      haptics.stop();
      props.onStop();
    } else if (press === "send") {
      sentAt.current = now;
      haptics.send();
      props.onSend();
    }
  };
};

/** MR-1c's model chip, the celestial alone; it opens the model sheet where the Host can change it. */
const CelestialChip = ({
  props,
  working,
  onPress,
  label,
}: {
  readonly props: ComposerProps;
  readonly working: boolean;
  readonly onPress: (() => void) | null;
  readonly label: string;
}) => {
  const { colours } = useTheme();

  return (
    <Pressable
      onPress={onPress ?? undefined}
      disabled={onPress === null}
      hitSlop={4}
      accessibilityRole="button"
      accessibilityLabel={`Model: ${label}`}
      accessibilityHint="Choose the harness, model, effort and permissions"
      style={[styles.body, { backgroundColor: colours.raised, borderColor: colours.hairline }]}
    >
      <Celestial
        body={sessionCelestial(props.celestial ?? null)}
        harness={props.harness}
        size={16}
        working={working}
      />
    </Pressable>
  );
};

type Send = ReturnType<typeof sendControl> & { readonly onPress: () => void };

/** MR-1c: the celestial as the model chip, the field on one line, attach, the mic and Send or Stop. */
const RestingComposer = ({
  props,
  model,
  send,
  onFocus,
}: {
  readonly props: ComposerProps;
  readonly model: Model;
  readonly send: Send;
  readonly onFocus: () => void;
}) => {
  const { colours } = useTheme();
  const blocked = props.mode.kind === "blocked";
  const attach = blocked ? null : (props.attach ?? null);
  const voice = blocked ? null : (props.voice ?? null);
  const working = props.workingSince !== null && props.asOf == null;

  return (
    <View
      style={[
        styles.box,
        styles.resting,
        { backgroundColor: colours.panel, borderColor: colours.hairline },
      ]}
    >
      <CelestialChip
        props={props}
        working={working}
        label={model?.label ?? props.model ?? "Default"}
        onPress={openSheet(props, model)}
      />
      <TextInput
        style={[styles.input, styles.restingInput, { color: colours.textStrong }]}
        value={props.text}
        onChangeText={props.onChange}
        onFocus={onFocus}
        placeholder={props.placeholder ?? placeholderFor(props.mode)}
        placeholderTextColor={colours.textSubtle}
        editable={send.editable}
        accessibilityLabel="Message"
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      />
      {attach?.pick == null ? null : <AttachButton onPress={attach.pick} compact />}
      {voice === null ? null : <MicButton voice={voice} large />}
      <SendButton
        stop={send.stop}
        disabled={send.disabled}
        label={send.label}
        onPress={send.onPress}
      />
    </View>
  );
};

/** Owns the model sheet over both layouts; only the chip's face changes as the composer rests. */
const WithModelSheet = ({
  props,
  context,
}: {
  readonly props: ComposerProps;
  readonly context: ModelSheetContext;
}) => {
  const model = useModelSheet(context);

  return (
    <>
      <ComposerLayout props={props} model={model} />
      <ModelSheet input={model} />
    </>
  );
};

export const Composer = (props: ComposerProps) =>
  props.sheet == null ? (
    <ComposerLayout props={props} model={null} />
  ) : (
    <WithModelSheet props={props} context={props.sheet} />
  );

const ComposerLayout = ({
  props,
  model,
}: {
  readonly props: ComposerProps;
  readonly model: Model;
}) => {
  const { colours } = useTheme();
  const { mode, text, harness, workingSince, attach = null, voice = null } = props;
  const blocked = mode.kind === "blocked";
  const working = workingSince !== null;

  const control = sendControl({
    mode,
    text,
    working,
    holding: props.attaching === true || props.canSend === false,
    staged: attach?.chips.some((chip) => chip.attachment !== null) ?? false,
    sendsEmpty: props.sendsEmpty === true,
    away: props.live === false || props.asOf != null,
  });

  const { stop } = control;
  const fieldId = usePastedImages(attach, !blocked);
  const moons = moonsOf(props.subagents ?? []);

  const [fit, measure] = useRowFit({
    running: moons.running,
    attach: attach !== null && !blocked,
    mic: voice !== null && !blocked,
  });

  const send = useSend(stop, props);
  const [focused, setFocused] = useState(false);
  // A sheet from the chip takes the keyboard; collapsing would unmount the sheet's owner.
  const sheetOpen = useSheetOpen();

  const notice = noticeOf(props, control.notice);

  const rests = composerRests({
    oneLine: props.oneLine === true,
    focused: focused || sheetOpen,
    text,
    requests: props.requests?.requests.length ?? 0,
    attachments: attach?.chips.length ?? 0,
    notice: notice !== null || props.attaching === true,
    settled: props.requests?.settled != null,
  });

  if (rests)
    return (
      <RestingComposer
        props={props}
        model={model}
        send={{ ...control, onPress: send }}
        onFocus={() => setFocused(true)}
      />
    );

  return (
    <View style={[styles.box, { backgroundColor: colours.panel, borderColor: colours.hairline }]}>
      {props.requests == null ? null : (
        <PendingRequests
          {...props.requests}
          harness={harness}
          subagents={props.subagents ?? []}
          workingSince={workingSince}
          asOf={props.asOf ?? null}
          onQueue={control.queue ? props.onQueue : null}
        />
      )}
      {props.head}
      <View style={styles.field}>
        {attach === null ? null : <AttachmentChips attach={attach} />}
        <FieldNotice notice={notice} />
        <TextInput
          style={[styles.input, { color: colours.textStrong }]}
          value={text}
          onChangeText={props.onChange}
          placeholder={props.placeholder ?? placeholderFor(mode)}
          placeholderTextColor={colours.textSubtle}
          editable={control.editable}
          autoFocus={props.autoFocus === true || focused}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          multiline
          accessibilityLabel="Message"
          nativeID={fieldId}
          maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        />
      </View>
      <View style={styles.row} onLayout={({ nativeEvent }) => measure(nativeEvent.layout.width)}>
        {props.control ?? (
          <SessionChip props={props} model={model} working={working && props.asOf == null} />
        )}
        <SubagentMoons harness={harness} moons={moons} shown={fit.moons} />
        <View style={styles.spring} />
        <Tools
          fit={props.unstarted === true ? { ...fit, ring: false } : fit}
          usage={props.contextUsage ?? null}
          attach={blocked ? null : attach}
          voice={blocked ? null : voice}
        />
        <SendButton stop={stop} disabled={control.disabled} label={control.label} onPress={send} />
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  suggested: { gap: 10, marginHorizontal: 4 },
  suggestedLabel: { ...mobileType.footnote, fontSize: 12, lineHeight: 16 },
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: 6,
    minHeight: 34,
    maxWidth: "100%",
    paddingHorizontal: 14,
    paddingVertical: 6,
    borderRadius: 17,
    borderWidth: 1,
  },
  chipLabel: { ...mobileType.subhead, fontWeight: "500", flexShrink: 1 },
  box: { borderRadius: 22, borderWidth: 1, padding: 6, gap: 6 },
  field: { gap: 8, paddingHorizontal: 6, paddingTop: 4 },
  notice: { ...mobileType.footnote },
  input: {
    ...mobileType.body,
    fontSize: 16,
    lineHeight: 21,
    minHeight: 36,
    maxHeight: 140,
    paddingVertical: 8,
    paddingHorizontal: 0,
  },
  row: { flexDirection: "row", alignItems: "center", gap: 6 },
  resting: { flexDirection: "row", alignItems: "center", gap: 8 },
  body: {
    width: 36,
    height: 36,
    borderRadius: 18,
    borderWidth: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  restingInput: { flex: 1, minHeight: 36, maxHeight: 36 },
  spring: { flex: 1 },
});
