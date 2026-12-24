import { expect } from "bun:test";
import { liveRequest, needsYouBody, showsLiveRequest, showsRequest } from "@polaris/protocol/relay";
import { redactAsked } from "../engine/session.approvals.ts";
import type { HarnessEvent } from "./HarnessDriver.ts";

/** Exercise the approval presentation with the fields the real Harness emitted. */
export const expectCommandPreview = (
  emitted: Extract<HarnessEvent, { _tag: "ApprovalRequested" }>,
  command: string
): void => {
  // As the Engine records it, with nothing redacted.
  const asked = { ...emitted, ...redactAsked(emitted, (text) => text) };
  expect(asked.commandText).toBe(command);
  const body = needsYouBody(asked);
  const preview = liveRequest(asked, []);

  expect(body).toBe(command);
  expect(showsRequest(body, asked)).toBe(true);
  expect(preview).toEqual({ line: command, whole: true });
  expect(showsLiveRequest(preview.line, asked)).toBe(true);

  for (const other of [asked.title, asked.detail]) {
    if (other === null || other === command) continue;
    expect(showsRequest(other, asked)).toBe(false);
    expect(showsLiveRequest(other, asked)).toBe(false);
  }
};
