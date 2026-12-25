import { offersAlwaysAllow } from "../../thread/requests.ts";
/**
 * An approval answered in place (Paper MX-C, MX-H): Approve / Always here / Deny under the command,
 * file change or tool; choice chips and Reply… for a question; a secret opens its agent session.
 * Approve is filled white.
 */
import { type ApprovalKind, type ApprovalRequest, approveLabel } from "@polaris/protocol";
import { mobileFont } from "@polaris/ui/tokens";
import { Match, Option } from "effect";
import { ComputerUseApproval } from "../../computerUse/index.ts";
import { useState, useSyncExternalStore } from "react";
import { Pressable, Text, TextInput, View } from "react-native";
import { themedStyles, useTheme } from "../../theme/index.ts";
import { harnessName } from "../model/format.ts";
import {
  answersInline,
  approvalDetail,
  askLine,
  quickQuestion,
  WELL_KINDS,
} from "../model/lines.ts";
import { haptics } from "../../motion/index.ts";
import type { Reply } from "../model/respond.ts";
import {
  type AnswerView,
  answerKeyOf,
  answers,
  answerViewOf,
  isLive,
  sendAnswer,
  showsFailure,
} from "../model/answer.ts";
import { CONTENT_TEXT_SCALE } from "../../theme/textScale.ts";
import { HiddenNote } from "./HiddenNote.tsx";

export interface ApprovalActionsProps {
  readonly approval: ApprovalRequest;
  /** The agent session's working directory: a command's `cd` into it isn't shown. */
  readonly cwd?: string | undefined;
  /** False while the Host isn't connected: shown, not answerable. */
  readonly enabled: boolean;
  readonly onReply: (reply: Reply) => Promise<void>;
  /** A question this card can't answer inline (several questions): open the agent session. */
  readonly onOpen: () => void;
  /** Where the agent session runs, which a computer use approval names. */
  readonly where: { readonly hostId: string; readonly host: string; readonly harness: string };
}

/** This request's answer, from the store keyed by the request (18-1); true once it was sent. */
const useSend = ({ approval, enabled, onReply, where }: ApprovalActionsProps) => {
  const key = answerKeyOf(where.hostId, approval.sessionId, approval.id);
  const action = useSyncExternalStore(answers.subscribe, () => answers.get(key)).value;
  const view = answerViewOf({ action, connected: enabled });

  const send = async (reply: Reply) => {
    if (!isLive(view)) return false;

    if (reply.kind !== "deny") haptics.approve();
    const outcome = await sendAnswer(key, () => onReply(reply));

    return Option.isSome(outcome) && outcome.value.ok;
  };

  return { view, live: isLive(view), send };
};

const Failed = ({ view }: { readonly view: AnswerView }) => {
  const styles = useStyles();

  return showsFailure(view) ? (
    <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.failed}>
      Couldn't send. Try again.
    </Text>
  ) : null;
};

/** Filled white for Approve and a first choice (never Starlight), outlined for other choices. */
type ButtonKind = "filled" | "outlined" | "plain" | "quiet";

const Button = ({
  label,
  kind = "plain",
  disabled,
  onPress,
}: {
  readonly label: string;
  readonly kind?: ButtonKind;
  readonly disabled: boolean;
  readonly onPress: () => void;
}) => {
  const styles = useStyles();
  const fill = { filled: styles.filled, outlined: styles.outlined, plain: null, quiet: null }[kind];

  const ink = { filled: styles.filledLabel, outlined: null, plain: null, quiet: styles.quietLabel }[
    kind
  ];

  return (
    <Pressable
      accessibilityRole="button"
      disabled={disabled}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        fill,
        disabled && styles.waiting,
        pressed ? styles.pressed : null,
      ]}
    >
      <Text
        maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
        style={[styles.label, ink]}
        numberOfLines={1}
      >
        {label}
      </Text>
    </Pressable>
  );
};

const Permission = (props: ApprovalActionsProps) => {
  const { approval, cwd, onOpen } = props;
  const styles = useStyles();
  const { view, live, send } = useSend(props);
  const detail = approvalDetail(approval, cwd);

  return (
    <View style={styles.block}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.ask}>
        {askLine(approval)}
      </Text>
      {detail === null ? null : (
        <View style={styles.command}>
          <Text
            maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
            style={styles.commandText}
            numberOfLines={detail.tooLong ? 4 : undefined}
            ellipsizeMode="middle"
          >
            {detail.preview}
          </Text>
        </View>
      )}
      <HiddenNote note={detail?.note ?? null} />
      {!answersInline(detail) ? (
        <Button label="Review it in the agent session" disabled={false} onPress={onOpen} />
      ) : (
        <View style={[styles.buttons, styles.wrap]}>
          <Button
            label={approveLabel(approval)}
            kind="filled"
            disabled={!live}
            onPress={() => void send({ kind: "approve" })}
          />
          {offersAlwaysAllow(approval) ? (
            <Button
              label="Always here"
              disabled={!live}
              onPress={() => void send({ kind: "always" })}
            />
          ) : null}
          <Button
            label="Deny"
            kind="quiet"
            disabled={!live}
            onPress={() => void send({ kind: "deny" })}
          />
        </View>
      )}
      <Failed view={view} />
    </View>
  );
};

/** Keeps its text until a send lands, so a failed reply can be sent again (18-1). */
const ReplyField = ({
  live,
  onSend,
  onCancel,
}: {
  readonly live: boolean;
  readonly onSend: (text: string) => void;
  readonly onCancel: () => void;
}) => {
  const styles = useStyles();
  const { colours } = useTheme();
  const [text, setText] = useState("");

  return (
    <TextInput
      maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
      autoFocus
      editable={live}
      style={styles.reply}
      value={text}
      onChangeText={setText}
      placeholder="Reply…"
      placeholderTextColor={colours.textSubtle}
      returnKeyType="send"
      onSubmitEditing={() => {
        if (text.trim() === "") onCancel();
        else if (live) onSend(text.trim());
      }}
      onBlur={() => {
        if (text.trim() === "") onCancel();
      }}
    />
  );
};

const Question = (props: ApprovalActionsProps) => {
  const { approval, onOpen } = props;
  const styles = useStyles();
  const { view, live, send } = useSend(props);
  const [replying, setReplying] = useState(false);
  const quick = quickQuestion(approval);

  return (
    <View style={styles.block}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.question}>
        <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.ask}>
          Asks ·{" "}
        </Text>
        {quick?.text ?? approval.title}
      </Text>
      {replying ? (
        <ReplyField
          live={live}
          onCancel={() => setReplying(false)}
          onSend={(text) => {
            void send({ kind: "answer", text }).then((sent) => {
              if (sent) setReplying(false);
            });
          }}
        />
      ) : (
        <View style={[styles.buttons, styles.wrap]}>
          {(quick?.choices ?? []).map((choice, index) => (
            <Button
              key={choice}
              label={choice}
              kind={index === 0 ? "filled" : "outlined"}
              disabled={!live}
              onPress={() => void send({ kind: "answer", text: choice })}
            />
          ))}
          <Button
            label={quick === null ? "Answer…" : "Reply…"}
            kind="quiet"
            disabled={!live}
            onPress={() => (quick === null ? onOpen() : setReplying(true))}
          />
        </View>
      )}
      <Failed view={view} />
    </View>
  );
};

/**
 * A session that needs you with no request in its feed: what it waits on is in the thread. A kept
 * row names what it `asked` and holds the request's place until `host` answers (ADR 0168).
 */
export const OpenToAnswer = ({
  asked,
  host,
  onOpen,
}: {
  readonly asked: ApprovalKind | null;
  readonly host: string;
  readonly onOpen: () => void;
}) => {
  const styles = useStyles();
  const well = asked !== null && WELL_KINDS.has(asked);

  return (
    <View style={styles.block}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.ask}>
        {well ? askLine({ kind: asked }) : "Needs your reply"}
      </Text>
      {well ? (
        <View style={styles.command}>
          <Text
            maxFontSizeMultiplier={CONTENT_TEXT_SCALE}
            style={[styles.commandText, styles.quietLabel]}
            numberOfLines={1}
          >
            Waiting for {host}
          </Text>
        </View>
      ) : null}
      <View style={styles.buttons}>
        <Button label="Open the agent session" kind="outlined" disabled={false} onPress={onOpen} />
      </View>
    </View>
  );
};

/** A Secret Request is typed only into its card in the agent session: never Approve or Deny. */
const Secret = ({ approval, onOpen }: ApprovalActionsProps) => {
  const styles = useStyles();

  return (
    <View style={styles.block}>
      <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.question}>
        <Text maxFontSizeMultiplier={CONTENT_TEXT_SCALE} style={styles.ask}>
          {askLine(approval)} ·{" "}
        </Text>
        {approval.title}
      </Text>
      <View style={styles.buttons}>
        <Button label="Open to answer" kind="outlined" disabled={false} onPress={onOpen} />
      </View>
    </View>
  );
};

const ComputerUse = (props: ApprovalActionsProps) => {
  const { approval, where } = props;
  const { view, live, send } = useSend(props);

  return (
    <>
      <ComputerUseApproval
        request={approval}
        hostId={where.hostId}
        host={where.host}
        harness={harnessName(where.harness)}
        live={live}
        onReply={(reply) => void send(reply)}
      />
      <Failed view={view} />
    </>
  );
};

/** Keyed by the request, so a session's next question opens on its choices, not a reply field. */
export const ApprovalActions = (props: ApprovalActionsProps) =>
  Match.value(props.approval.kind).pipe(
    Match.when("question", () => <Question key={props.approval.id} {...props} />),
    Match.when("secret", () => <Secret key={props.approval.id} {...props} />),
    Match.whenOr("app", "headed-input", () => <ComputerUse key={props.approval.id} {...props} />),
    Match.orElse(() => <Permission key={props.approval.id} {...props} />)
  );

/** Paper MX-C's approval block: 14pt medium controls, 34pt pills, the command in a ground well. */
const useStyles = themedStyles((colours) => ({
  block: { gap: 8, paddingTop: 8 },
  ask: {
    fontFamily: mobileFont.sans,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "500",
    color: colours.needsYouText,
  },
  command: {
    backgroundColor: colours.ground,
    borderColor: colours.hairline,
    borderWidth: 1,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
  },
  commandText: {
    fontFamily: mobileFont.mono,
    fontSize: 13,
    lineHeight: 18,
    color: colours.textDefault,
  },
  buttons: { flexDirection: "row", alignItems: "center", gap: 6, paddingTop: 2 },
  wrap: { flexWrap: "wrap" },
  waiting: { opacity: 0.55 },
  button: {
    minHeight: 34,
    paddingHorizontal: 15,
    borderRadius: 999,
    alignItems: "center",
    justifyContent: "center",
    maxWidth: "100%",
  },
  filled: { backgroundColor: colours.textStrong },
  outlined: {
    backgroundColor: colours.raised,
    borderColor: colours.hairline,
    borderWidth: 1,
  },
  pressed: { transform: [{ scale: 0.97 }] },
  label: {
    fontFamily: mobileFont.sans,
    fontSize: 14,
    lineHeight: 18,
    fontWeight: "500",
    color: colours.textDefault,
  },
  filledLabel: { color: colours.panel },
  quietLabel: { color: colours.textSubtle },
  question: {
    fontFamily: mobileFont.sans,
    fontSize: 14,
    lineHeight: 19,
    color: colours.textDefault,
  },
  reply: {
    fontFamily: mobileFont.sans,
    fontSize: 15,
    lineHeight: 21,
    color: colours.textStrong,
    borderWidth: 1,
    borderColor: colours.hairline,
    borderRadius: 18,
    paddingHorizontal: 14,
    paddingVertical: 7,
  },
  failed: {
    fontFamily: mobileFont.sans,
    fontSize: 13,
    lineHeight: 18,
    color: colours.failedText,
  },
}));
