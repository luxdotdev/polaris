/**
 * A pull request in Review: its detail from GitHub, its diff from the Review Checkout
 * (checked out on first open where a Workspace holds the repository), and Viewed synced
 * with GitHub.
 */
import type { ReviewCheckoutBlocker } from "@polaris/protocol";
import { Match } from "effect";
import { useEffect } from "react";
import type { HostView } from "../../../../shared/api.ts";
import type { PullSubject } from "../../../routes/review.ts";
import { useApp } from "../../../shell/hooks.ts";
import { usePlaces } from "../checkout/useCheckout.ts";
import { repoName, useCheckoutMemory } from "../checkout/store.ts";
import { checkOutOnce, useCheckoutAsk, useHostAnswered } from "../data/autoCheckout.ts";
import { type PullDetail, usePullDetail } from "../data/pullDetail.ts";
import { pullSource, scopeSource } from "../data/source.ts";
import { checkoutInputOf, CheckoutView, checkoutViewOf } from "../model/checkoutView.ts";
import { useCommitScope } from "../overview/model/scope.ts";
import { useReviewDiff } from "../data/useReviewDiff.ts";
import { reviewSlots, subjectKey } from "../surface.ts";
import { type Placeholder, ReviewBody } from "./ReviewBody.tsx";
import { pullUrlOf, usePullCommands } from "./pullMenu.tsx";
import { PullHeader } from "./SubjectHeader.tsx";
import { HeaderActions } from "../merge/ui/HeaderActions.tsx";

const labelOf = (hosts: ReadonlyArray<HostView>, hostKey: string) =>
  hosts.find((h) => h.key === hostKey)?.label ?? hostKey;

const blockerText = (blocker: ReviewCheckoutBlocker | undefined) =>
  blocker === undefined
    ? "Its host couldn’t fetch the pull request"
    : Match.value(blocker).pipe(
        Match.tagsExhaustive({
          FetchFailed: ({ message }) => message,
          ShallowClone: () => "This host’s clone is shallow: fetch its full history to review here",
          Dirty: () => "The checkout has local edits",
          LocalCommits: () => "The checkout has local commits",
          InUse: () => "A session or terminal is working in the checkout",
        })
      );

const removedFact = "Choose a host in the checkout menu to review its diff";

const placeholderOf = (
  view: CheckoutView,
  hosts: ReadonlyArray<HostView>,
  detail: PullDetail
): Placeholder =>
  CheckoutView.$match(view, {
    NoWorkspace: () => ({
      title: "No workspace has this repository",
      fact: "Open a folder with it on a host to check it out there",
    }),
    CheckingOut: ({ hostKey }) => checkingOut(hosts, hostKey),
    AutoCheckout: ({ place }) => checkingOut(hosts, place.hostKey),
    Blocked: ({ blocker }) => ({
      title: "The review checkout is blocked",
      fact: blockerText(blocker),
    }),
    ReadingPull: () => ({
      title: "Reading the pull request",
      fact: "A host checks it out once GitHub answers",
    }),
    PullUnreadable: () => ({
      title: "Couldn’t read the pull request",
      fact: detail.kind === "failed" ? detail.error.message : "GitHub didn’t answer",
    }),
    NotCheckedOut: ({ reason }) => ({
      title: "Not checked out",
      fact: Match.value(reason).pipe(
        Match.when("merged", () => `This pull request is merged. ${removedFact}`),
        Match.when("closed", () => `This pull request is closed. ${removedFact}`),
        Match.when("removed", () => `Its review checkout was removed. ${removedFact}`),
        Match.when("refused", () => `Its host couldn’t check it out. ${removedFact}`),
        Match.exhaustive
      ),
    }),
    WaitingForHost: ({ hostKey }) => ({
      title: "Waiting for a host",
      fact: `${labelOf(hosts, hostKey)} checks it out once it’s connected`,
    }),
  });

const checkingOut = (hosts: ReadonlyArray<HostView>, hostKey: string): Placeholder => ({
  title: `Checking out on ${labelOf(hosts, hostKey)}`,
  fact: "Fetching the pull request with this host’s git credentials",
});

export const PullReview = ({ subject }: { readonly subject: PullSubject }) => {
  const { pull } = subject;
  const detail = usePullDetail(pull);
  const models = useApp((s) => s.hostModels);
  const hosts = useApp((s) => s.hosts);
  const places = usePlaces(pull);
  const lastHost = useCheckoutMemory((s) => s.lastHost[repoName(pull.repo)] ?? null);
  const state = pullSource(pull, models, places, lastHost);
  const scope = useCommitScope(subjectKey(subject));
  const ready = state.kind === "ready" ? state.source : null;
  const diff = useReviewDiff(ready === null || scope === null ? ready : scopeSource(ready, scope));
  const loaded = detail.kind === "ok" ? detail.detail : null;
  const ask = useCheckoutAsk(pull);

  useHostAnswered(pull, state.kind === "ready" || state.wait.kind !== "none");

  const connected = (key: string) =>
    hosts.some((h) => h.key === key && h.status.state === "connected");

  const checkoutView =
    state.kind === "waiting"
      ? checkoutViewOf(
          checkoutInputOf({
            wait: state.wait,
            detail,
            places,
            lastHost,
            connected,
            ask,
          })
        )
      : null;

  const autoPlace =
    checkoutView !== null && CheckoutView.$is("AutoCheckout")(checkoutView)
      ? checkoutView.place
      : null;

  useEffect(() => {
    if (autoPlace !== null && loaded !== null) checkOutOnce(autoPlace, pull, loaded);
  }, [autoPlace, loaded, pull]);

  const key = subjectKey(subject);

  const slotProps = {
    subject,
    checkout:
      state.kind === "ready" ? { hostKey: state.source.hostKey, checkout: state.checkout } : null,
  };

  const { CheckoutChip, PrimaryAction } = reviewSlots.current;
  const name = `${pull.repo.owner}/${pull.repo.name}`;
  const url = loaded?.url ?? pullUrlOf(pull);

  usePullCommands(pull.number, url);

  return (
    <section
      data-testid="pull-review"
      data-pull={pull.pullId ?? ""}
      className="flex min-h-0 min-w-0 flex-1 gap-2"
    >
      <ReviewBody
        header={
          <PullHeader
            name={name}
            number={pull.number}
            detail={loaded}
            url={url}
            actions={
              <HeaderActions
                pull={pull}
                detail={loaded}
                checkout={
                  slotProps.checkout === null
                    ? null
                    : {
                        ...slotProps.checkout,
                        hostLabel: labelOf(hosts, slotProps.checkout.hostKey),
                      }
                }
                chip={<CheckoutChip {...slotProps} />}
                primary={<PrimaryAction {...slotProps} />}
              />
            }
          />
        }
        subjectKey={key}
        slotProps={slotProps}
        place={
          slotProps.checkout === null
            ? null
            : {
                hostKey: slotProps.checkout.hostKey,
                root: slotProps.checkout.checkout.path,
                workspaceId: slotProps.checkout.checkout.workspaceId,
              }
        }
        diff={diff}
        session={null}
        shownTurn={null}
        mergeBase={state.kind === "ready" ? state.checkout.mergeBase : null}
        schema={null}
        traces={null}
        pullViewed={
          scope !== null
            ? null
            : {
                pull: { repo: pull.repo, number: pull.number },
                pullId: loaded?.id ?? pull.pullId ?? "",
                files: loaded?.files ?? [],
              }
        }
        placeholder={checkoutView === null ? null : placeholderOf(checkoutView, hosts, detail)}
      />
    </section>
  );
};
