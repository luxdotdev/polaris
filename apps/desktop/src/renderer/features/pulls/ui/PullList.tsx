/**
 * Review with no subject open: the pull request list (Paper R3, DESIGN.md Review → Pull
 * requests). Every Workspace on every Host matched by git remote, hidden ones included;
 * Review requested / Mine / Other open; an account filter; "Review a PR by URL".
 */
import { Button, cn, EmptyState, PixelCheckIcon, PixelForkIcon, PixelKeyIcon } from "@polaris/ui";
import { type KeyboardEvent, useMemo, useState } from "react";
import type { Capability } from "@polaris/protocol";
import type { OpenPull } from "../../../../shared/api.ts";
import type { WorkspaceRef } from "../../../../shared/github.ts";
import { openPull, openSessionReview } from "../../../routes/review.ts";
import { connectionLabel } from "../../../shell/copy.ts";
import { useApp, useShellActions } from "../../../shell/hooks.ts";
import { useNow } from "../../../shell/useNow.ts";
import type { AppState } from "../../../store/store.ts";
import { useWorkerQueue } from "../../review/constellation/useWorkerQueue.ts";
import { notWorkers } from "../../review/model/queue.ts";
import { sessionsOf } from "../../review/model/sessions.ts";
import { checkoutsByPull } from "../model/checkouts.ts";
import {
  type GroupId,
  listModel,
  type ListModel,
  type PlaceOf,
  readyInfos,
  type RowModel,
} from "../model/list.ts";
import { EMPTY_LIST, githubStateOf } from "../model/githubState.ts";
import { accountNotice, type Notice, noticesOf } from "../model/notices.ts";
import { hasClientCapability } from "../../bridge.ts";
import { usePulls } from "../store.ts";
import { AccountMark } from "./AccountMark.tsx";
import { ByUrl } from "./ByUrl.tsx";
import { NoticeRow } from "./Notice.tsx";
import { LANES, PullRow, ROW_X } from "./PullRow.tsx";
import { accountFilterOf, captionShown, PullPage, pullPageOf } from "./pageView.ts";
import { useRiskLanes } from "./useRiskLanes.ts";
import { useSessionChanges } from "./useSessionChanges.ts";

const placeOfFrom =
  (hosts: AppState["hosts"], models: AppState["hostModels"]): PlaceOf =>
  (ref: WorkspaceRef) => {
    const host = hosts.find((h) => h.key === ref.hostKey);

    if (host === undefined) return null;

    return {
      workspace: models[ref.hostKey]?.workspaces.get(ref.workspaceId)?.name ?? null,
      hostLabel: host.label,
      connected: host.status.state === "connected",
      state: connectionLabel[host.status.state],
    };
  };

/** ↑/↓ between rows, as in the sidebar. */
const moveFocus = (event: KeyboardEvent<HTMLElement>) => {
  if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

  const rows = [...event.currentTarget.querySelectorAll<HTMLElement>("[data-pull-row]")];
  const index = rows.findIndex((row) => row === document.activeElement);
  const next = rows[index + (event.key === "ArrowDown" ? 1 : -1)];

  if (index === -1 || next === undefined) return;
  event.preventDefault();
  next.focus();
};

const Header = ({
  title,
  caption,
}: {
  readonly title: string;
  readonly caption: string | null;
}) => (
  <div className="flex flex-col gap-1">
    <h1 className="text-display text-text-strong font-medium tracking-[-0.015em]">{title}</h1>
    {caption === null ? null : (
      <p className="text-caption text-text-subtle" data-testid="pulls-caption">
        {caption}
      </p>
    )}
  </div>
);

const ColumnHeads = () => (
  <div
    className={cn(
      "border-hairline text-caption text-text-subtle flex h-(--spacing-tree-row) shrink-0 items-center border-b",
      ROW_X
    )}
  >
    <span className="w-(--spacing-tree-row) shrink-0" />
    <span className="min-w-0 flex-1">Pull request</span>
    <span className={cn(LANES.workspace, "shrink-0")}>Workspace</span>
    <span className={cn(LANES.changes, "shrink-0")}>Changes</span>
    <span className={cn(LANES.risk, "shrink-0")}>Risk</span>
    <span className={cn(LANES.updated, "shrink-0 text-right")}>Updated</span>
  </div>
);

interface AccountFilterProps {
  readonly accounts: ReadonlyArray<{
    readonly id: number;
    readonly login: string;
    readonly avatarUrl: string;
  }>;
  readonly value: number | null;
  readonly onChange: (id: number | null) => void;
}

const segment = (on: boolean) =>
  cn(
    "flex h-6 cursor-default items-center gap-1.5 rounded-[5px] px-2.5 text-caption",
    on
      ? "bg-fill-selected text-text-strong font-medium"
      : "text-text-subtle hover:text-text-default"
  );

const AccountFilter = ({ accounts, value, onChange }: AccountFilterProps) => {
  if (accounts.length === 0) return null;

  return (
    <div
      role="group"
      aria-label="Accounts"
      className="rounded-control border-hairline bg-surface-sunken flex h-[30px] shrink-0 items-center gap-0.5 border p-0.5"
    >
      <button
        type="button"
        aria-pressed={value === null}
        className={segment(value === null)}
        onClick={() => onChange(null)}
      >
        All accounts
      </button>
      {accounts.map((account, index) => (
        <button
          key={account.id}
          type="button"
          aria-pressed={value === account.id}
          className={segment(value === account.id)}
          onClick={() => onChange(account.id)}
        >
          <AccountMark index={index} />
          {account.login}
        </button>
      ))}
    </div>
  );
};

/** Nobody signed in, no keychain, or nothing open: one pane (DESIGN.md, Empty states). */
const Empty = ({
  kind,
  onAddAccount,
}: {
  readonly kind: "signed-out" | "no-keychain" | "none" | "loading";
  readonly onAddAccount: () => void;
}) => {
  if (kind === "loading")
    return (
      <EmptyState
        icon={<PixelForkIcon size={24} />}
        title="Checking GitHub"
        fact="Pull requests appear here as they load"
      />
    );

  if (kind === "no-keychain") {
    return (
      <EmptyState
        icon={<PixelKeyIcon size={24} />}
        title="Polaris can’t keep a GitHub sign-in here"
        fact="No system keychain available to save your GitHub sign-in."
      />
    );
  }

  if (kind === "signed-out") {
    return (
      <EmptyState
        data-testid="pulls-signed-out"
        icon={<PixelForkIcon size={24} />}
        title="Sign in to GitHub to see pull requests"
        fact="Open pull requests across your workspaces."
        action={
          <Button variant="secondary" onClick={onAddAccount}>
            Add GitHub account
          </Button>
        }
      />
    );
  }

  return (
    <EmptyState
      data-testid="pulls-empty"
      icon={<PixelCheckIcon size={24} />}
      title="No open pull requests"
      fact="Nothing waiting for review across your workspaces."
    />
  );
};

/** The account picked has nothing open: say so for it, and offer every account back. */
const NoneForAccount = ({
  login,
  onShowAll,
}: {
  readonly login: string;
  readonly onShowAll: () => void;
}) => (
  <EmptyState
    data-testid="pulls-none-for-account"
    icon={<PixelCheckIcon size={24} />}
    title={`No open pull requests for ${login}`}
    fact="Agent sessions show under All accounts."
    action={
      <Button variant="secondary" onClick={onShowAll}>
        Show all accounts
      </Button>
    }
  />
);

interface GroupsProps {
  readonly model: ListModel;
  readonly expanded: ReadonlySet<GroupId>;
  readonly onExpand: (expanded: ReadonlySet<GroupId>) => void;
  readonly onOpen: (row: RowModel) => void;
}

const Groups = ({ model, expanded, onExpand, onOpen }: GroupsProps) => (
  <div className="flex flex-col gap-0.5" onKeyDown={moveFocus} role="presentation">
    <ColumnHeads />
    {model.groups.map((group) => (
      <div key={group.id} className="flex flex-col gap-0.5" data-testid={`pulls-group-${group.id}`}>
        <h2 className="text-caption text-text-subtle flex items-center gap-2 px-[calc(var(--spacing-row-x)+2px)] pt-[calc(var(--spacing-gap)+6px)] pb-[calc(var(--spacing-gap)-2px)]">
          {group.label}
          <span className="tabular">{group.count}</span>
        </h2>
        {group.rows.map((row) => (
          <PullRow key={row.id} row={row} onOpen={onOpen} />
        ))}
        {group.more === 0 ? null : (
          <button
            type="button"
            className={cn(
              "text-caption text-text-subtle hover:text-text-default flex h-[calc(var(--spacing-row)+4px)] cursor-default items-center text-left",
              ROW_X
            )}
            onClick={() => onExpand(new Set([...expanded, group.id]))}
          >
            <span className="w-(--spacing-tree-row) shrink-0" />
            Show {group.more} more
          </button>
        )}
      </div>
    ))}
  </div>
);

const Notices = ({
  notices,
  onAddAccount,
}: {
  readonly notices: ReadonlyArray<Notice>;
  readonly onAddAccount: () => void;
}) =>
  notices.map((notice) => (
    <NoticeRow key={notice.key} notice={notice} onAddAccount={onAddAccount} />
  ));

export interface PullListProps {
  /** Settings → GitHub accounts. */
  readonly onAddAccount: () => void;
}

export const PullList = ({ onAddAccount }: PullListProps) => {
  const list = usePulls((s) => s.list);
  const accounts = usePulls((s) => s.accounts);
  const dismissed = usePulls((s) => s.dismissed);
  const hosts = useApp((s) => s.hosts);
  const models = useApp((s) => s.hostModels);
  const actions = useShellActions();
  const now = useNow(30_000);
  const [accountId, setAccountId] = useState<number | null>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<GroupId>>(new Set());

  const placeOf = useMemo(() => placeOfFrom(hosts, models), [hosts, models]);
  const found = useMemo(() => checkoutsByPull(models), [models]);

  const can = useMemo(() => {
    const capable = new Map(hosts.map((h) => [h.key, new Set(h.status.capabilities)]));

    return (capability: Capability) => (hostKey: string) =>
      capable.get(hostKey)?.has(capability) ?? false;
  }, [hosts]);

  const latest = useMemo(() => can("review.latest-summary"), [can]);
  const acceptLatest = useMemo(() => can("session.accept-latest"), [can]);
  const riskOf = useRiskLanes(found, latest);
  const { workers } = useWorkerQueue();
  const sessions = useMemo(() => notWorkers(sessionsOf(models), workers), [models, workers]);
  const ready = useMemo(() => readyInfos(sessions), [sessions]);
  const changesOf = useSessionChanges(ready, acceptLatest);

  const { model, filter } = useMemo(() => {
    const hostOf = (hostKey: string) => {
      const host = hosts.find((h) => h.key === hostKey);

      return host === undefined
        ? null
        : {
            hostLabel: host.label,
            connected: host.status.state === "connected",
            state: connectionLabel[host.status.state],
          };
    };

    const checkouts = new Map(
      [...found].map(([pull, f]) => [
        pull,
        hosts.find((h) => h.key === f.hostKey)?.label ?? f.hostKey,
      ])
    );

    const input = {
      list: list ?? EMPTY_LIST,
      accounts,
      accountId,
      placeOf,
      checkouts,
      riskOf,
      sessions,
      hostOf,
      changesOf,
      expanded,
      now,
    };

    const picked = listModel(input);
    // A pick whose segment is gone (signed out, one account left) filters nothing.
    const inForce = accountFilterOf(accountId, picked.accounts);

    return {
      model: inForce === accountId ? picked : listModel({ ...input, accountId: inForce }),
      filter: inForce,
    };
  }, [
    list,
    accounts,
    accountId,
    placeOf,
    found,
    riskOf,
    sessions,
    changesOf,
    hosts,
    expanded,
    now,
  ]);

  const notices = useMemo(
    () =>
      list === null
        ? []
        : noticesOf({ list, hostLabelOf: (ref) => placeOf(ref)?.hostLabel ?? null, dismissed }),
    [list, placeOf, dismissed]
  );

  const open = (pull: OpenPull) => openPull(actions, pull);

  const openRow = (row: RowModel) =>
    row.kind === "pull" ? open(row.pull) : openSessionReview(actions, row.hostKey, row.sessionId);

  const githubEnabled = hasClientCapability("github");
  const github = githubStateOf(accounts, list);
  const page = pullPageOf({ github, total: model.total, filter, offered: model.accounts });
  const showAll = () => setAccountId(null);

  return (
    <section
      data-testid="pull-list"
      className="flex min-h-0 min-w-0 flex-1 flex-col gap-[calc(var(--spacing-section)-4px)] overflow-y-auto px-[calc(var(--spacing-section)+16px)] pt-(--spacing-tree-row) pb-[calc(var(--spacing-section)+16px)]"
    >
      <div className="flex items-end gap-4">
        <div className="min-w-0 flex-1">
          <Header
            title={githubEnabled ? "Pull requests" : "Review"}
            caption={githubEnabled && captionShown(page) ? model.caption : null}
          />
        </div>
        {githubEnabled ? (
          <>
            <AccountFilter accounts={model.accounts} value={filter} onChange={setAccountId} />
            <ByUrl onOpen={open} />
          </>
        ) : null}
      </div>
      {githubEnabled && PullPage.$is("Rows")(page) && page.accountNotice !== null ? (
        <NoticeRow notice={accountNotice(page.accountNotice)} onAddAccount={onAddAccount} />
      ) : null}
      {/* Every page carries the list's notices: an empty list still says what hides rows. */}
      {githubEnabled ? <Notices notices={notices} onAddAccount={onAddAccount} /> : null}
      {githubEnabled ? (
        PullPage.$match(page, {
          Loading: () => <Empty kind="loading" onAddAccount={onAddAccount} />,
          NoKeychain: () => <Empty kind="no-keychain" onAddAccount={onAddAccount} />,
          SignedOut: () => <Empty kind="signed-out" onAddAccount={onAddAccount} />,
          // The failed poll's error notice above says why nothing is listed.
          Unreachable: () => null,
          NoneOpen: () => <Empty kind="none" onAddAccount={onAddAccount} />,
          NoneForAccount: ({ login }) => <NoneForAccount login={login} onShowAll={showAll} />,
          Rows: () => (
            <Groups model={model} expanded={expanded} onExpand={setExpanded} onOpen={openRow} />
          ),
        })
      ) : model.total === 0 ? (
        <EmptyState
          data-testid="pulls-empty"
          icon={<PixelCheckIcon size={24} />}
          title="No sessions ready for review"
          fact="Agent sessions with turns to review appear here."
        />
      ) : (
        <Groups model={model} expanded={expanded} onExpand={setExpanded} onOpen={openRow} />
      )}
    </section>
  );
};
