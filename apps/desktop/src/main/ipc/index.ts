/**
 * Wires the typed bridge into Electron: `request` through `ipcMain.handle`,
 * subscriptions per window. Only frames loaded from the app's own origin may
 * call in.
 */
import { browserHandlers, limitOf } from "../browser/index.ts";
import { mayRequest } from "../browser/limit.ts";
import { MediaTokens, MEDIA_SCHEME } from "../media.ts";
import { protocol } from "electron";
import { keybindingRecording } from "./keybindingRecording.ts";
import { ipcMain, type WebContents, type WebFrameMain } from "electron";
import { Cause, Effect, Exit, flow, Option, Schema } from "effect";
import { CHANNELS, type IpcError, type Result } from "../../shared/api.ts";
import type { ClientRuntime } from "../hosts.ts";
import { RequestEnvelope, SubscribeEnvelope, UnsubscribeEnvelope } from "../../shared/contract.ts";
import {
  isRequestMethod,
  type RequestContext,
  requestHandlers,
  requestRunner,
} from "./requests.ts";
import { windowSubscriptions, type WindowSubscriptions } from "./subscriptions.ts";
import { PredictionNotifications } from "../../shared/predictionOutcomes.ts";
import { decodeRendererSpans, type DesktopSelfTraces } from "../selfTraces/index.ts";
import { decodeRendererCrash, type RendererCrash } from "../../shared/crash.ts";

export interface IpcInput {
  readonly runtime: ClientRuntime;
  readonly context: RequestContext;
  /** Whether a frame's URL belongs to the app (the `app://` origin, or the dev server). */
  readonly trusted: (url: string) => boolean;
  /** Self-Traces (ADR 0095): the renderer's Spans and the Trace a request runs in. */
  readonly selfTraces?: Pick<DesktopSelfTraces, "ingestRenderer" | "withRendererTrace">;
  /** A renderer crash, decoded, for the crash log (main/crashes). */
  readonly crashes?: (report: RendererCrash) => void;
}

const decodeRequest = flow(
  Schema.decodeUnknownEffect(RequestEnvelope),
  Effect.mapError((error): IpcError => ({ code: "InvalidInput", message: error.message }))
);

const decodeSubscribe = Schema.decodeUnknownOption(SubscribeEnvelope);

const decodeUnsubscribe = Schema.decodeUnknownOption(UnsubscribeEnvelope);

const rejected = (message: string): Result<never> => ({
  ok: false,
  error: { code: "Forbidden", message },
});

const senderTrusted = (frame: WebFrameMain | null, trusted: IpcInput["trusted"]) =>
  frame !== null && trusted(frame.url);

interface Sent {
  readonly sender: WebContents;
  readonly senderFrame: WebFrameMain | null;
}

export const registerIpc = ({ runtime, context, trusted, selfTraces, crashes }: IpcInput) => {
  /** The main window: a popped-out Browser's reaches its own session's `browser.*` and no more. */
  const fromMain = ({ sender, senderFrame }: Sent) =>
    senderTrusted(senderFrame, trusted) && limitOf(sender) === null;

  const recording = keybindingRecording(trusted);

  ipcMain.handle(
    CHANNELS.keybindingRecording,
    (event, active) => fromMain(event) && recording(event, active)
  );

  const handlers = requestHandlers(context);
  const popoutHandlers = { ...handlers, ...browserHandlers(context.browser, "window") };

  const windows = new Map<number, WindowSubscriptions>();
  const media = new MediaTokens();
  protocol.handle(MEDIA_SCHEME, (request) => media.respond(request));
  const mediaOwners = new Map<number, ReturnType<typeof requestHandlers>>();

  const observedMediaOwners = new WeakSet<WebContents>();

  const handlersOf = (sender: WebContents) => {
    const existing = mediaOwners.get(sender.id);

    if (existing) return existing;

    const read = (
      hostKey: string,
      path: string,
      offset: number,
      length: number,
      signal?: AbortSignal
    ) => runtime.runPromise(handlers["files.read"]({ hostKey, path, offset, length }), { signal });

    const owned = requestHandlers({
      ...context,
      media: {
        open: async ({ hostKey, path }) => {
          const meta = await read(hostKey, path, 0, 1);

          if (sender.isDestroyed() || mediaOwners.get(sender.id) !== owned)
            throw new Error("Media viewer closed");

          if (
            !/^(audio|video)\//.test(meta.mimeType) ||
            !Number.isSafeInteger(meta.size) ||
            meta.size < 0
          )
            throw new Error("This file is not playable media");

          return {
            url: media.open(sender.id, {
              size: meta.size,
              mimeType: meta.mimeType,
              read: async (offset, length, signal) => {
                const result = await read(hostKey, path, offset, length, signal);

                return result.content.kind === "text"
                  ? new TextEncoder().encode(result.content.text)
                  : result.content.bytes;
              },
            }),
          };
        },
        revoke: (url) => media.revoke(sender.id, url),
      },
    });

    mediaOwners.set(sender.id, owned);

    const retire = () => {
      media.retire(sender.id);
      mediaOwners.delete(sender.id);
    };

    if (!observedMediaOwners.has(sender)) {
      observedMediaOwners.add(sender);
      sender.once("destroyed", retire);
      sender.on("did-start-navigation", (details) => {
        if (details.isMainFrame && !details.isSameDocument) retire();
      });
    }

    return owned;
  };

  ipcMain.on(CHANNELS.predictionOutcome, (event, message) => {
    if (!fromMain(event)) return;
    Option.map(
      Schema.decodeUnknownOption(PredictionNotifications["prediction.outcome"])(message),
      (record) => context.predictionOutcomes?.record(record)
    );
  });
  ipcMain.on(CHANNELS.predictionKeystrokes, (event, message) => {
    if (!fromMain(event)) return;
    Option.map(
      Schema.decodeUnknownOption(PredictionNotifications["prediction.keystrokes"])(message),
      (record) => context.predictionOutcomes?.keystrokes(record)
    );
  });

  const subscriptionsOf = (sender: WebContents) => {
    let subs = windows.get(sender.id);

    if (subs === undefined) {
      subs = windowSubscriptions({
        runtime,
        prediction: context.predictionBridge,
        browser: context.browser,
        limit: limitOf(sender),
        target: {
          isDestroyed: () => sender.isDestroyed(),
          send: (channel, entries) => sender.send(channel, entries),
        },
      });
      windows.set(sender.id, subs);
      sender.once("destroyed", () => {
        windows.get(sender.id)?.dispose();
        windows.delete(sender.id);
      });
      // A reload drops the renderer's listeners; its old subscriptions must go too.
      sender.on("did-start-navigation", (details) => {
        if (!details.isMainFrame || details.isSameDocument) return;
        windows.get(sender.id)?.dispose();
        windows.delete(sender.id);
      });
    }

    return subs;
  };

  /** Which handlers answer this sender's `method`; a popped-out window's are its own. */
  const handlersFor = (sender: WebContents, method: string) => {
    if (limitOf(sender) !== null) return popoutHandlers;

    return method.startsWith("media.") ? handlersOf(sender) : handlers;
  };

  ipcMain.handle(CHANNELS.request, async (event, message): Promise<Result<unknown>> => {
    if (!senderTrusted(event.senderFrame, trusted)) return rejected("untrusted sender");

    const limit = limitOf(event.sender);

    const exit = await runtime.runPromiseExit(
      Effect.flatMap(decodeRequest(message), ({ method, input, trace }) => {
        if (limit !== null && !mayRequest(limit, { method, input }))
          return Effect.fail<IpcError>({
            code: "Forbidden",
            message: `this window can't ask for "${method}"`,
          });

        const run = isRequestMethod(method)
          ? requestRunner(handlersFor(event.sender, method), method)(input)
          : Effect.fail<IpcError>({ code: "UnknownMethod", message: `no method "${method}"` });

        return selfTraces === undefined ? run : selfTraces.withRendererTrace(trace, method, run);
      })
    );

    return Exit.match(exit, {
      onSuccess: (value) => ({ ok: true, value }),
      onFailure: (cause): Result<never> => ({
        ok: false,
        error: Option.getOrElse(Cause.findErrorOption(cause), (): IpcError => ({
          code: "Defect",
          message: Cause.pretty(cause),
        })),
      }),
    });
  });

  ipcMain.on(CHANNELS.selfSpans, (event, message) => {
    if (!fromMain(event)) return;
    Option.map(decodeRendererSpans(message), (spans) => selfTraces?.ingestRenderer(spans));
  });

  ipcMain.on(CHANNELS.crash, (event, message) => {
    if (!fromMain(event)) return;
    Option.map(decodeRendererCrash(message), (report) => crashes?.(report));
  });

  ipcMain.on(CHANNELS.subscribe, (event, message) => {
    if (!senderTrusted(event.senderFrame, trusted)) return;

    Option.map(decodeSubscribe(message), subscriptionsOf(event.sender).subscribe);
  });

  ipcMain.on(CHANNELS.unsubscribe, (event, message) => {
    Option.map(decodeUnsubscribe(message), ({ id }) =>
      windows.get(event.sender.id)?.unsubscribe(id)
    );
  });

  return {
    dispose: () => {
      media.dispose();
      mediaOwners.clear();
      protocol.unhandle(MEDIA_SCHEME);

      for (const subs of windows.values()) subs.dispose();
      windows.clear();
      void context.predictionBridge?.dispose();
      ipcMain.removeHandler(CHANNELS.request);
      ipcMain.removeAllListeners(CHANNELS.subscribe);
      ipcMain.removeAllListeners(CHANNELS.unsubscribe);
      ipcMain.removeAllListeners(CHANNELS.predictionOutcome);
      ipcMain.removeAllListeners(CHANNELS.predictionKeystrokes);
      ipcMain.removeAllListeners(CHANNELS.selfSpans);
      ipcMain.removeAllListeners(CHANNELS.crash);
    },
  };
};
