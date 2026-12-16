/**
 * A pull request header's right side: Reviewers, the checkout chip, Merge and the primary
 * slot (Submit review), with the palette's "Merge #88…" and "Request reviewers on #88…".
 */
import { type ReactNode, useEffect } from "react";
import { Button } from "@polaris/ui";
import type { IpcError, OpenPull } from "../../../../../shared/api.ts";
import type { PullDetailView } from "../../../../../shared/github.ts";
import { useApp, useCommands } from "../../../../shell/hooks.ts";
import type { Held } from "../../checkout/actions.ts";
import { openPanel } from "../data/panels.ts";
import { refreshActions, usePullActions } from "../data/store.ts";
import { HeaderView, headerViewOf } from "../model/header.ts";
import { linkedSessionOf } from "../model/local.ts";
import { MergeAction } from "./MergeAction.tsx";
import { Reviewers } from "./Reviewers.tsx";

/** What, when it changes, makes the merge state worth asking GitHub again. */
const signatureOf = (detail: PullDetailView | null) =>
  detail === null
    ? ""
    : [
        detail.state,
        detail.isDraft,
        detail.headRefOid,
        detail.baseRefOid,
        JSON.stringify(detail.checks ?? null),
        detail.timeline?.length ?? 0,
      ].join(":");

const usePaletteCommands = (number: number, merge: boolean, request: boolean) => {
  const registry = useCommands();

  useEffect(() => {
    return registry.contribute([
      ...(merge
        ? [
            {
              id: "review.merge",
              title: `Merge #${number}…`,
              palette: {
                group: "workspace" as const,
                keywords: ["pull request", "squash", "rebase", "github"],
              },
              handler: { run: () => openPanel("merge") },
            },
          ]
        : []),
      ...(request
        ? [
            {
              id: "review.requestReviewers",
              title: `Request reviewers on #${number}…`,
              palette: {
                group: "workspace" as const,
                keywords: ["pull request", "reviewer", "ask", "github"],
              },
              handler: { run: () => openPanel("reviewers") },
            },
          ]
        : []),
    ]);
  }, [registry, number, merge, request]);
};

export interface HeaderActionsProps {
  readonly pull: OpenPull;
  readonly detail: PullDetailView | null;
  readonly checkout: Held | null;
  /** The checkout chip. */
  readonly chip: ReactNode;
  /** The primary slot (Submit review). */
  readonly primary: ReactNode;
}

/** Retry for a merge state that couldn't load, or whose last refresh failed. */
const MergeRetry = ({
  pull,
  error,
  stale,
}: {
  readonly pull: OpenPull;
  readonly error: IpcError;
  readonly stale: boolean;
}) => (
  <Button
    variant="ghost"
    size="sm"
    data-testid="merge-retry"
    title={error.message}
    className="font-normal"
    onClick={() => void refreshActions(pull)}
  >
    <span className="text-text-subtle">{stale ? "Not refreshed" : "Couldn’t load merge"} ·</span>
    Retry
  </Button>
);

export const HeaderActions = ({ pull, detail, checkout, chip, primary }: HeaderActionsProps) => {
  const view = headerViewOf(usePullActions(pull, signatureOf(detail)));
  const models = useApp((s) => s.hostModels);
  const hosts = useApp((s) => s.hosts);
  const labelOf = (key: string) => hosts.find((h) => h.key === key)?.label ?? key;
  const session = linkedSessionOf(models, labelOf, pull);
  const ready = HeaderView.$is("Ready")(view) ? view : null;

  usePaletteCommands(
    pull.number,
    ready !== null && ready.merge.kind !== "hidden",
    ready?.request === true
  );

  const merge = HeaderView.$match(view, {
    Loading: () => null,
    Unavailable: ({ error }) => <MergeRetry pull={pull} error={error} stale={false} />,
    Ready: ({ actions, merge: button, stale }) => (
      <>
        {stale === null ? null : <MergeRetry pull={pull} error={stale} stale />}
        <MergeAction
          pull={pull}
          actions={actions}
          button={button}
          commits={detail?.commits ?? 0}
          checkout={checkout}
          session={session}
        />
      </>
    ),
  });

  return (
    <>
      {ready?.reviewers === true && (
        <Reviewers
          pull={pull}
          view={ready.actions.reviewers}
          viewer={ready.actions.merge.viewerLogin}
        />
      )}
      {chip}
      {merge}
      {primary}
    </>
  );
};
