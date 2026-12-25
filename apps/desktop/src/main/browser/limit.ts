/**
 * What a popped-out Browser's window may ask of main (ADR 0169): its own session's Browser and
 * nothing else. The limit follows the sender itself, since a page can change its own URL.
 */
import { Option, Schema } from "effect";
import { SessionId } from "@polaris/protocol";
import type { BrowserAt, BrowserRequestInputs } from "../../shared/browserContract.ts";

/** A window's `webContents`, told apart by identity. */
interface Sender {
  readonly id: number;
}

const bound = new WeakMap<Sender, BrowserAt>();

/** Limits a window's sender to one session's Browser, for as long as it lives. */
export const bindWindow = (sender: Sender, at: BrowserAt) => void bound.set(sender, at);

/** The session a sender is limited to; null for the main window, which has no such limit. */
export const limitOf = (sender: Sender): BrowserAt | null => bound.get(sender) ?? null;

const REQUESTS: ReadonlySet<string> = new Set<keyof typeof BrowserRequestInputs>([
  "browser.openTab",
  "browser.closeTab",
  "browser.activateTab",
  "browser.navigate",
  "browser.back",
  "browser.forward",
  "browser.reload",
  "browser.devtools",
  "browser.show",
  "browser.hide",
  "browser.pick",
  "browser.cancelPick",
  "browser.bringBack",
]);

const named = Schema.decodeUnknownOption(
  Schema.Struct({ hostKey: Schema.String, sessionId: SessionId })
);

interface Asked {
  readonly input: unknown;
}

const namesOwn = (at: BrowserAt, { input }: Asked) =>
  Option.exists(
    named(input),
    ({ hostKey, sessionId }) => hostKey === at.hostKey && sessionId === at.sessionId
  );

export const mayRequest = (at: BrowserAt, asked: Asked & { readonly method: string }) =>
  REQUESTS.has(asked.method) && namesOwn(at, asked);

/** Its tabs, and `browser.window`, which answers with the sender's own session. */
export const maySubscribe = (at: BrowserAt, asked: Asked & { readonly kind: string }) =>
  asked.kind === "browser.window" || (asked.kind === "browser.tabs" && namesOwn(at, asked));
