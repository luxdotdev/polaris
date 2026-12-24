/** The Session screen's text, and whether it shows all of what its approval asks. */
import { type ApprovalRequest, approvalDisplay, attentionRequests } from "@polaris/sdk";
import { drawsAll, rowsOf, VISIBLE_ROWS } from "./fits.ts";
import { MAX_TEXT } from "./page.ts";
import { bytesOf, clip, MAX_ROW_BYTES, type SessionRow, STATE_LABEL, titleOf } from "./sessions.ts";

export interface SessionScreen {
  readonly content: string;
  /** Whether the oldest approval's request is all on screen, so Approve may be offered (V-564). */
  readonly whole: boolean;
}

const HINT = "\n\nTap: actions · hold: speak · double-tap: back";

/** "Idle · Plan · Mac": a planning session says so, in the Desktop App's word. */
const statusLine = (row: SessionRow) =>
  [
    STATE_LABEL[row.entry.session.state],
    ...(row.entry.session.permissionMode === "plan" ? ["Plan"] : []),
    row.hostName,
  ].join(" · ");

const page = (top: string, body: string): string =>
  `${top}\n\n${clip(body, MAX_TEXT - bytesOf(top) - bytesOf(HINT) - 2)}${HINT}`;

/** CU4: an app approval asks "Use ‹app›?", headed input "Take mouse and keyboard?" with its app. */
const computerUse = ({ kind, title, app }: ApprovalRequest): string | null => {
  if (kind === "app") return `Use ${app?.name ?? title}?`;

  if (kind !== "headed-input") return null;

  return app === undefined ? "Take mouse and keyboard?" : `Take mouse and keyboard? · ${app.name}`;
};

interface Asked {
  /** What it asks, in a line. */
  readonly ask: string;
  /** What it asks about, under that line. */
  readonly text: string;
}

const asked = (approval: ApprovalRequest): Asked => {
  const { text, title } = approvalDisplay(approval);
  const use = computerUse(approval);

  if (use !== null) return { ask: use, text: approval.detail ?? "" };

  if (approval.kind === "command" && approval.commandText !== undefined)
    return { ask: "Run this command?", text: title === null ? text : `${text}\n${title}` };

  return title === null
    ? { ask: `Approval: ${text}`, text: "" }
    : { ask: `Approval: ${title}`, text };
};

const lines = (parts: ReadonlyArray<string>) => parts.filter((part) => part !== "").join("\n");

/** Why the glasses don't show all of a request the rules would let them answer. */
const unfit = (top: string, request: string): string | null => {
  if (!drawsAll(request)) return "The glasses can't draw all of this request.";
  const shown = `${top}\n\n${request}`;

  return rowsOf(shown) > VISIBLE_ROWS || bytesOf(shown) + bytesOf(HINT) > MAX_TEXT
    ? "This request is too long to approve here."
    : null;
};

const approvalScreen = (top: string, approval: ApprovalRequest, more: string): SessionScreen => {
  if (approval.kind === "question") {
    const body = lines([`Question: ${approval.title}`, approval.detail ?? "", more]);

    return { content: page(top, body), whole: false };
  }

  const { ask, text } = asked(approval);
  const note = approvalDisplay(approval).note ?? unfit(top, lines([ask, text]));

  // The note comes before a text that may run off the screen.
  const why = note === null ? "" : `${note} Approve it in the Polaris app.`;

  return { content: page(top, lines([why, ask, text, more])), whole: note === null };
};

const lastBody = ({ session, lastTurnPreview }: SessionRow["entry"]) => {
  if (session.state === "failed" && session.lastError !== null)
    return `Error: ${session.lastError}`;

  if (session.lastReplyPreview) return `Last reply: ${session.lastReplyPreview}`;

  return lastTurnPreview === null ? "No turns yet" : `Last turn: ${lastTurnPreview}`;
};

export const sessionScreen = (row: SessionRow, notice: string | null): SessionScreen => {
  const requests = attentionRequests(row.entry);
  const approval = requests[0];
  const title = titleOf(row.entry);

  const top = [
    // Beside a request the title keeps to one line, so it can't push the request away.
    approval === undefined ? clip(title, 200) : clip(title.replaceAll(/\s+/g, " "), MAX_ROW_BYTES),
    clip(statusLine(row), 200),
    ...(notice === null ? [] : [clip(notice, 200)]),
  ].join("\n");

  return approval === undefined
    ? { content: page(top, lastBody(row.entry)), whole: false }
    : approvalScreen(top, approval, requests.length > 1 ? `and ${requests.length - 1} more` : "");
};
