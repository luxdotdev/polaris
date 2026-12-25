/**
 * The Bash commands Claude sent, where Claude Code reports them shortened: it drops a leading
 * `cd <its current directory> &&` from the `tool_use` it gives the SDK, but not from the stream.
 */
import type { SDKPartialAssistantMessage } from "@anthropic-ai/claude-agent-sdk";
import { Option, Schema } from "effect";

type StreamEvent = SDKPartialAssistantMessage["event"];

const decodeSent = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Struct({ command: Schema.String }))
);

/** One `cd` to one directory and the `&&` after it: all that Claude Code drops. */
const DROPPED = /^\s*cd\s+(?:"[^"]*"|'[^']*'|(?:\\.|[^\s"'\\;&|<>()])+)\s*&&\s*$/;

/** `sent`, when `reported` is it without its leading `cd … &&`; else undefined. */
const shortened = (sent: string, reported: string) =>
  sent.length > reported.length &&
  sent.endsWith(reported) &&
  DROPPED.test(sent.slice(0, -reported.length))
    ? sent
    : undefined;

/** The item field that keeps a command as sent; none when it is the reported one. */
export const sentCommandFields = (sentCommand: string | undefined) =>
  sentCommand === undefined ? {} : { sentCommand };

export class SentCommands {
  /** Bash calls whose input is still streaming, by block (`messageId:index`). */
  private readonly open = new Map<string, { readonly id: string; json: string }>();
  /** Streamed commands by tool call id, until the call's result takes them. */
  private readonly sent = new Map<string, string>();

  onEvent(block: string, event: StreamEvent): void {
    if (event.type === "content_block_start") {
      if (event.content_block.type === "tool_use" && event.content_block.name === "Bash")
        this.open.set(block, { id: event.content_block.id, json: "" });
    } else if (event.type === "content_block_delta") {
      const open = this.open.get(block);

      if (open !== undefined && event.delta.type === "input_json_delta")
        open.json += event.delta.partial_json;
    } else if (event.type === "content_block_stop") this.close(block);
  }

  private close(block: string): void {
    const open = this.open.get(block);

    if (open === undefined) return;
    this.open.delete(block);
    const input = decodeSent(open.json);

    if (Option.isSome(input)) this.sent.set(open.id, input.value.command);
  }

  /** The command call `id` was streamed as; its block may still be open once all of it came. */
  private streamed(id: string): string | undefined {
    const sent = this.sent.get(id);

    if (sent !== undefined) return sent;

    for (const open of this.open.values())
      if (open.id === id) return Option.getOrUndefined(decodeSent(open.json))?.command;

    return undefined;
  }

  /** `of`, for the call's last item. */
  take(id: string, reported: string | null): string | undefined {
    const sent = this.of(id, reported);
    this.sent.delete(id);

    return sent;
  }

  /** The command call `id` was sent as, when it isn't the `reported` one. */
  of(id: string, reported: string | null): string | undefined {
    const sent = this.streamed(id);

    return sent === undefined || reported === null ? undefined : shortened(sent, reported);
  }

  /** Drops what a Turn that ended left behind. */
  clear(): void {
    this.open.clear();
    this.sent.clear();
  }
}
