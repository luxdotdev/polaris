import type { CommandId } from "@polaris/protocol";
import { isResetReceipt } from "./resetReceipt.ts";

export const FOREGROUND_REPORT_PREFIX = "subagent-foreground:";

export type ReceiptNamespace = "reset" | "startup" | "subagent-foreground";

export const reservedReceiptNamespace = (id: CommandId): ReceiptNamespace | undefined => {
  if (isResetReceipt(id)) return "reset";

  if (id.startsWith(FOREGROUND_REPORT_PREFIX)) return "subagent-foreground";

  if (id.endsWith(":start") || id.endsWith(":startup-failed")) return "startup";

  return undefined;
};
