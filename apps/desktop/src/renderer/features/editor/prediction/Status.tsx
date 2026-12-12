/**
 * The status bar's tab completion item and its card (DESIGN.md, Tab completion status card):
 * the star and a short label; hover or focus opens the card after 300ms, click or ↵ at once
 * with focus on its first action, as the Session context card does.
 */
import { HoverCard, HoverCardContent, HoverCardTrigger, PixelPolarisIcon } from "@polaris/ui";
import { type FocusEvent, useEffect, useId, useRef, useState } from "react";
import { hostInSentence } from "../../../shell/hostCopy.ts";
import { useApp, useCommands } from "../../../shell/hooks.ts";
import { polaris } from "../../bridge.ts";
import { DEFAULT_PREDICTION_PREFERENCES } from "../../../../shared/predictionPlacement.ts";
import { inSentence } from "../../settings/editor/placementRows.ts";
import { fileKey } from "../model/drafts.ts";
import { basename } from "../explorer/model/paths.ts";
import { useTrustStatus } from "../trust/store.ts";
import { runCardAction } from "./card/actions.ts";
import { CompletionCard } from "./card/CompletionCard.tsx";
import { useMemoryLine, useMetrics, useServerReport } from "./card/hooks.ts";
import { gb } from "./card/managed.ts";
import {
  type CardRunId,
  isCardOpen,
  leaveCompletionCard,
  sendCard,
  useCompletionCard,
} from "./card/machine.ts";
import { completionCard, type CardAction } from "./card/model.ts";
import { setHostPreferences, usePrediction, watchManaged } from "./store.ts";
import { clientCopy } from "../../../../shared/clientCopy.ts";
import { FIT_COMPLETIONS, useCompletionsFit } from "../ui/useStatusFit.ts";

const message = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause));

export interface PredictionStatusProps {
  readonly hostKey: string;
  /** The open file, for its Workspace's trust. */
  readonly path?: string | undefined;
}

export const PredictionStatus = ({ hostKey, path }: PredictionStatusProps) => {
  const host = useApp((state) => state.hosts.find((item) => item.key === hostKey));
  const state = usePrediction((value) => value);
  const trust = useTrustStatus(path === undefined ? "" : fileKey(hostKey, path));
  const commands = useCommands();
  const api = polaris();
  const titleId = useId();
  const content = useRef<HTMLDivElement>(null);
  const acknowledged = useRef(false);
  const card = useCompletionCard(hostKey);
  const open = isCardOpen(card);
  // Click or ↵ opens it at once and moves focus in; hover leaves focus in the editor.
  const { focusIn, line: outcome } = card.context;
  const running = card.context.running;
  const [revision, setRevision] = useState(0);
  const fit = useCompletionsFit();
  const inspection = state.inspections[hostKey];

  const offer =
    host?.status.state === "connected" && !state.configured && inspection?.offer === true;

  // Coming back to this Host's editor never finds the card still open.
  useEffect(() => () => leaveCompletionCard(hostKey), [hostKey]);

  useEffect(() => {
    if (!offer || acknowledged.current) return;
    acknowledged.current = true;
    void api.request("prediction.discoveryShown", {});
  }, [api, offer]);

  // The portal mounts the content a frame after `open`, so focus waits for it.
  useEffect(() => {
    if (!open || !focusIn) return;

    const frame = requestAnimationFrame(() =>
      content.current?.querySelector<HTMLElement>("[data-action]:not([role=switch])")?.focus()
    );

    return () => cancelAnimationFrame(frame);
  }, [open, focusIn]);

  const clientName = inSentence(inspection?.clientLabel ?? clientCopy().localHost);

  const input = {
    connection: host?.status.state,
    hostName: hostInSentence(host),
    hostKey,
    loaded: state.loaded,
    enabled: state.enabled,
    offer,
    preferences: state.preferences[hostKey] ?? DEFAULT_PREDICTION_PREFERENCES,
    inspection,
    result: state.enabled ? state.results[hostKey] : undefined,
    failure: state.failures[hostKey],
    trusted: trust === null ? null : trust.trust.trusted,
  };

  const preview = completionCard({ ...input, server: null, memory: null, metrics: null });
  const target = preview.target;
  const managed = preview.managed;
  const managedSide = managed?.side;

  // The managed server pushes its phases (a download, a lazy start) while completion is on.
  useEffect(() => {
    if (managedSide === undefined || (!open && !state.enabled)) return;

    return watchManaged(api, hostKey, managedSide);
  }, [api, hostKey, managedSide, open, state.enabled]);

  const ownsTarget = managed !== null && managed.status.endpoint?.url === target?.endpoint.url;
  const server = useServerReport(api, hostKey, target, open && !ownsTarget, revision);
  const probed = useMemoryLine(api, open, target?.side === "client" && !ownsTarget, clientName);
  const metrics = useMetrics(api, open);

  const memory =
    ownsTarget && managed.status.memoryBytes !== null
      ? `Polaris model server on ${target?.machine} · ${gb(managed.status.memoryBytes)} of memory, counted apart from Polaris`
      : probed;

  const view = completionCard({ ...input, server: server.report, memory, metrics });

  // One action at a time: `run` is taken only while the card is open and idle.
  const settle = (id: CardRunId, task: () => Promise<string | null>) => {
    if (!sendCard(hostKey, { type: "run", id })) return;
    task().then(
      (text) => {
        if (id === "check-again") setRevision((n) => n + 1);
        sendCard(hostKey, {
          type: "settled",
          line: text === null ? null : { text, failed: false },
        });
      },
      (cause: unknown) =>
        sendCard(hostKey, { type: "settled", line: { text: message(cause), failed: true } })
    );
  };

  const run = (action: CardAction) =>
    settle(action.id, () =>
      runCardAction(action, {
        api,
        hostKey,
        view,
        remember: server.remember,
        openSettings: () => {
          sendCard(hostKey, { type: "close" });
          commands.runAny("settings.editor");
        },
      })
    );

  const chooseModel = (model: string | null) =>
    settle("choose-model", () =>
      setHostPreferences(api, hostKey, { model, format: null }).then(() => null)
    );

  // Focus moving into the card isn't leaving it; Radix closes a hover card on the trigger's blur.
  const within = (event: FocusEvent) =>
    event.relatedTarget instanceof Node && content.current?.contains(event.relatedTarget) === true;

  return (
    <HoverCard
      open={open}
      onOpenChange={(next) =>
        void sendCard(hostKey, next ? { type: "open", focus: false } : { type: "close" })
      }
    >
      <HoverCardTrigger asChild>
        <button
          type="button"
          data-testid="prediction-status"
          data-kind={view.kind}
          data-fit={FIT_COMPLETIONS}
          data-fit-label={view.label}
          aria-label={`Tab completion: ${view.title}`}
          aria-expanded={open}
          onBlur={(event) => {
            if (within(event)) event.preventDefault();
          }}
          onClick={() => void sendCard(hostKey, { type: "open", focus: true })}
          className="text-caption text-text-subtle hover:text-text-default focus-visible:outline-starlight flex shrink-0 cursor-default items-center gap-1.5 rounded-sm whitespace-nowrap focus-visible:outline-2"
        >
          <PixelPolarisIcon
            aria-hidden
            size={12}
            className={view.kind === "serving" ? "shrink-0" : "shrink-0 opacity-50"}
          />
          {fit === "label" ? <span>{view.label}</span> : null}
        </button>
      </HoverCardTrigger>
      <HoverCardContent
        side="top"
        align="end"
        ref={content}
        tabIndex={-1}
        role="dialog"
        aria-labelledby={titleId}
        data-testid="completion-card"
        data-kind={view.kind}
        onBlur={(event) => {
          if (!within(event)) sendCard(hostKey, { type: "blur" });
        }}
        collisionPadding={12}
        className="flex w-auto flex-col overflow-visible border-0 bg-transparent p-0 shadow-none outline-none"
      >
        {/* Sized to the room above the status row; only the card's body scrolls (rule/popover-fits-window). */}
        <CompletionCard
          className="shadow-float max-h-(--radix-hover-card-content-available-height)"
          file={path === undefined ? null : basename(path)}
          view={view}
          running={running}
          outcome={outcome}
          titleId={titleId}
          onRun={run}
          onModel={chooseModel}
        />
      </HoverCardContent>
    </HoverCard>
  );
};
