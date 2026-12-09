import type { CommandId } from "@polaris/protocol";
import { isResetReceipt } from "./resetReceipt.ts";

export type ReceiptNamespace = "reset" | "startup";

export const reservedReceiptNamespace = (id: CommandId): ReceiptNamespace | undefined => {
  if (isResetReceipt(id)) return "reset";

  if (id.endsWith(":start") || id.endsWith(":startup-failed")) return "startup";

  return undefined;
};
