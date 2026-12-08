import type { SessionRecord } from "../../store/model.ts";

/** The Session machine's held state; the Attempt stays assigned (ADR 0130). */
export const limitHeld = (record: SessionRecord | undefined): boolean =>
  record?.session.state === "limited";
