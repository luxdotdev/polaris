import type { CommandId } from "@polaris/protocol";
import { isResetReceipt } from "./resetReceipt.ts";

export const FOREGROUND_REPORT_PREFIX = "subagent-foreground:";

/** The scheduler's firings and its callers' change receipts (`schedules/firing.ts`). */
export const SCHEDULE_RECEIPT = /^schedules?:/u;

export type ReceiptNamespace = "reset" | "schedule" | "startup" | "subagent-foreground";

export const reservedReceiptNamespace = (id: CommandId): ReceiptNamespace | undefined => {
  if (isResetReceipt(id)) return "reset";

  if (id.startsWith(FOREGROUND_REPORT_PREFIX)) return "subagent-foreground";

  if (id.endsWith(":start") || id.endsWith(":startup-failed")) return "startup";

  if (SCHEDULE_RECEIPT.test(id)) return "schedule";

  return undefined;
};
