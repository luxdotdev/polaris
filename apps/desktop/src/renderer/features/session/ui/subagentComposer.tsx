/**
 * Output's Subagent tab composer for a Polaris Subagent (ADR 0143): a message to it is a Turn in
 * its own session, queued behind one in flight. Its report then notes what the user sent.
 */
import type { SessionId } from "@polaris/protocol";
import { Button, Textarea } from "@polaris/ui";
import { type KeyboardEvent, useState } from "react";
import { Commands } from "../../../commands.ts";
import { send } from "../dispatch.ts";

/** ↵ sends; ⇧↵ is a new line; nothing sends while blank or a send is in flight. */
export const sendsOn = (event: Pick<KeyboardEvent, "key" | "shiftKey" | "nativeEvent">) =>
  event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing;

export const SubagentComposer = ({
  hostKey,
  session,
  name,
}: {
  readonly hostKey: string;
  readonly session: SessionId;
  /** The Subagent's name, for the placeholder and the accessible names. */
  readonly name: string;
}) => {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);
  const text = draft.trim();

  const submit = async () => {
    if (text === "" || sending) return;
    setSending(true);

    const ok = await send(
      hostKey,
      Commands.SendTurn({ sessionId: session, prompt: text, attachments: [] }),
      `Couldn't message ${name}`
    );

    setSending(false);

    if (ok) setDraft("");
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (!sendsOn(event)) return;
    event.preventDefault();
    void submit();
  };

  return (
    <form
      className="border-hairline flex shrink-0 items-end gap-2 border-t px-4 py-3"
      data-testid="subagent-composer"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <Textarea
        bare
        rows={1}
        value={draft}
        placeholder={`Message ${name}`}
        aria-label={`Message ${name}`}
        className="max-h-40 min-h-7 py-1"
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={onKeyDown}
      />
      <Button type="submit" size="sm" disabled={text === "" || sending}>
        Send
      </Button>
    </form>
  );
};
