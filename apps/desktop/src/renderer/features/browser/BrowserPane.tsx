/**
 * The Browser tab's body in Output (DESIGN.md, Output → Browser; Paper "Browser (ENG-615)" B1–B3):
 * the session's tabs, the toolbar and URL bar, and the area main lays the page's view over.
 */
import type { SessionId, WorkspaceId } from "@polaris/protocol";
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  CloseIcon,
  CodeIcon,
  cn,
  CursorIcon,
  GlobeIcon,
  type Harness,
  harnessHue,
  harnessTextVar,
  IconButton,
  LockIcon,
  PickElementIcon,
  PlusIcon,
  ReloadIcon,
  ServerIcon,
} from "@polaris/ui";
import { Predicate } from "effect";
import { type KeyboardEvent, useRef } from "react";
import type { BrowserTab, BrowserTabId } from "../../../shared/browserContract.ts";
import { polaris } from "../bridge.ts";
import { type BarAt, startPick, stepBar, stillSent, submitBar, useBar } from "./bar.ts";
import { browserKey } from "./feed.ts";
import { displayUrl, tabLabel } from "./model.ts";
import { attachPick } from "./pick.ts";
import { useBrowserPlacement, useOverlayOpen } from "./placement.ts";
import { useBrowserUi } from "./state.ts";
import { barOf, type BarView, paneOf, PaneView } from "./view.ts";
import { OutputEmpty } from "../../shell/OutputEmpty.tsx";

export interface BrowserPaneProps {
  readonly hostKey: string;
  readonly workspaceId: WorkspaceId;
  readonly sessionId: SessionId;
  readonly harness: Harness | null;
  /** The Host's name, for the empty state ("Host addresses load from Vega Studio"). */
  readonly hostLabel: string;
  /** The Host stages attachments, so a picked element can go to the next message. */
  readonly canAttach: boolean;
}

type Target = Pick<BrowserPaneProps, "hostKey" | "sessionId">;

const onTab = ({ hostKey, sessionId }: Target, tabId: BrowserTabId) => ({
  hostKey,
  sessionId,
  tabId,
});

/** Who drives a tab, by name: its Subagent, else the session's Harness. */
const agentName = (tab: BrowserTab, harness: Harness | null) => {
  const fallback = harness === null ? "The agent" : harnessHue(harness).name;

  return Predicate.isTagged(tab.openedBy, "Subagent") ? tab.openedBy.name : fallback;
};

const TabButton = ({
  tab,
  active,
  harness,
  target,
}: {
  readonly tab: BrowserTab;
  readonly active: boolean;
  readonly harness: Harness | null;
  readonly target: Target;
}) => {
  const byAgent = !Predicate.isTagged(tab.openedBy, "User");
  const subagent = Predicate.isTagged(tab.openedBy, "Subagent") ? tab.openedBy.name : null;
  const hue = harness === null ? undefined : harnessTextVar(harness);

  return (
    <div
      className={cn(
        "group/tab rounded-control flex h-7 max-w-52 min-w-0 shrink items-center",
        active ? "bg-fill-selected" : "hover:bg-fill-hover"
      )}
      data-testid="browser-tab"
    >
      <button
        type="button"
        aria-pressed={active}
        onClick={() => void polaris().request("browser.activateTab", onTab(target, tab.tabId))}
        className="flex h-full min-w-0 cursor-default items-center gap-2 pl-2.5"
      >
        {byAgent ? (
          <CursorIcon
            size={12}
            className="shrink-0"
            style={{ color: tab.agentDriving ? hue : undefined }}
          />
        ) : (
          <GlobeIcon size={12} className="text-text-faint shrink-0" />
        )}
        {subagent === null ? null : (
          <span className="text-caption shrink-0 font-medium" style={{ color: hue }}>
            {subagent}
          </span>
        )}
        <span
          className={cn("text-caption truncate", active ? "text-text-strong" : "text-text-subtle")}
        >
          {tabLabel(tab)}
        </span>
      </button>
      <button
        type="button"
        aria-label="Close tab"
        onClick={() => void polaris().request("browser.closeTab", onTab(target, tab.tabId))}
        className={cn(
          "text-text-subtle hover:text-text-strong mx-1 grid size-5 shrink-0 cursor-default place-items-center rounded",
          !active && "opacity-0 group-hover/tab:opacity-100 focus-visible:opacity-100"
        )}
      >
        <CloseIcon size={12} />
      </button>
    </div>
  );
};

/** The URL bar's lead: the Host address badge, the padlock for https, else a globe. */
const Origin = ({ tab }: { readonly tab: BrowserTab | null }) => {
  if (tab?.hostAddress === true)
    return (
      <span
        className="bg-fill-selected text-caption text-text-default flex h-5 shrink-0 items-center gap-1.5 rounded px-1.5"
        data-testid="host-address-badge"
      >
        <ServerIcon size={12} className="text-starlight" />
        Host address
      </span>
    );

  if (tab?.url.startsWith("https://") === true)
    return <LockIcon size={12} className="text-text-subtle mx-1 shrink-0" aria-label="Secure" />;

  return <GlobeIcon size={12} className="text-text-faint mx-1 shrink-0" />;
};

interface BarProps {
  readonly bar: BarView;
  readonly at: BarAt;
  /** Pick mode: null when the Host can't take the pick as an attachment. */
  readonly pick: { readonly toggle: () => void } | null;
  readonly workspaceId: WorkspaceId;
}

const UrlBar = ({ bar, at, workspaceId }: BarProps) => {
  const input = useRef<HTMLInputElement>(null);
  const { target, tab } = bar;

  // ↵ acts on the target its text was typed for; only this ↵'s answer counts, while it's waited on.
  const go = async () => {
    const sent = submitBar(at);

    if (sent === null) return;
    const { attempt, on, text } = sent;

    const result =
      on === "new"
        ? await polaris().request("browser.openTab", { ...at, workspaceId, url: text })
        : await polaris().request("browser.navigate", { ...onTab(at, on), url: text });

    // As in a browser, the page has the focus once it loads; not if the bar was left meanwhile.
    const still = stillSent(at, attempt);

    stepBar(at, { type: "answered", attempt, ok: result.ok });

    if (result.ok && still) input.current?.blur();
  };

  const leave = () => stepBar(at, { type: "leave" });

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && bar.draft !== null) {
      event.preventDefault();
      void go();
    }

    if (event.key === "Escape") {
      leave();
      event.currentTarget.blur();
    }
  };

  return (
    <label
      className={cn(
        "border-hairline bg-surface-sunken rounded-control flex h-7 min-w-0 flex-1 items-center gap-1.5 border pr-2 pl-1",
        "focus-within:border-starlight",
        bar.failed && "border-failed/60"
      )}
    >
      <Origin tab={target === "new" ? null : tab} />
      <input
        ref={input}
        // The empty state's one action, and the + button's: typing a URL. A new key mounts it focused.
        key={bar.autoFocus ? "typing" : "showing"}
        autoFocus={bar.autoFocus}
        value={bar.draft ?? (target === "new" || tab === null ? "" : displayUrl(tab.url))}
        placeholder="Enter a URL or a host address"
        spellCheck={false}
        aria-label="Address"
        aria-invalid={bar.failed}
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => stepBar(at, { type: "edit", text: event.currentTarget.value })}
        onBlur={leave}
        onKeyDown={onKeyDown}
        className="text-code-inline text-text-default placeholder:text-text-faint min-w-0 flex-1 bg-transparent font-mono outline-none placeholder:font-sans"
        data-testid="browser-url"
      />
    </label>
  );
};

const Toolbar = (props: BarProps) => {
  const { bar, at } = props;
  const { tab } = bar;

  const on = (run: (tabId: BrowserTabId) => void) => () => {
    if (tab !== null) run(tab.tabId);
  };

  return (
    <div className="flex h-10 shrink-0 items-center gap-0.5 px-2">
      <IconButton
        size="sm"
        label="Back"
        icon={<ChevronLeftIcon size={14} />}
        disabled={tab?.canGoBack !== true}
        onClick={on((id) => void polaris().request("browser.back", onTab(at, id)))}
      />
      <IconButton
        size="sm"
        label="Forward"
        icon={<ChevronRightIcon size={14} />}
        disabled={tab?.canGoForward !== true}
        onClick={on((id) => void polaris().request("browser.forward", onTab(at, id)))}
      />
      <IconButton
        size="sm"
        label="Reload"
        icon={<ReloadIcon size={14} />}
        disabled={tab === null}
        onClick={on(
          (id) => void polaris().request("browser.reload", { ...onTab(at, id), ignoreCache: false })
        )}
      />
      <span className="w-1 shrink-0" />
      <UrlBar {...props} />
      <span className="w-1 shrink-0" />
      {props.pick === null ? null : (
        <IconButton
          size="sm"
          label={bar.picking ? "Stop picking" : "Pick an element"}
          icon={<PickElementIcon size={14} />}
          aria-pressed={bar.picking}
          // An agent's CDP clicks would land on the overlay and pick for the user.
          disabled={tab === null || tab.agentDriving}
          onClick={props.pick.toggle}
          className={bar.picking ? "bg-fill-selected text-text-strong" : undefined}
          data-testid="browser-pick"
        />
      )}
      <IconButton
        size="sm"
        label={bar.devtoolsOpen ? "Close DevTools" : "Open DevTools"}
        icon={<CodeIcon size={14} />}
        disabled={tab === null}
        onClick={on((tabId) => stepBar(at, { type: "devtools", tabId }))}
      />
    </div>
  );
};

/** A thin strip over the page while an agent drives the tab. */
const Driving = ({
  tab,
  harness,
}: {
  readonly tab: BrowserTab;
  readonly harness: Harness | null;
}) => {
  const hue = harness === null ? undefined : harnessTextVar(harness);

  return (
    <div
      className="bg-surface-sunken text-caption flex h-7 shrink-0 items-center gap-2 border-b px-3"
      style={{
        borderColor: hue === undefined ? undefined : `color-mix(in srgb, ${hue} 28%, transparent)`,
      }}
      data-testid="browser-driving"
    >
      <CursorIcon size={12} style={{ color: hue }} />
      <span style={{ color: hue }}>{agentName(tab, harness)} is using this tab</span>
    </div>
  );
};

/** Over the page while pick mode is on: what to do, and how to stop. */
const Picking = ({ onCancel }: { readonly onCancel: () => void }) => (
  <div
    className="border-hairline bg-surface-sunken text-caption flex h-7 shrink-0 items-center gap-2 border-b px-3"
    role="status"
    data-testid="browser-picking"
  >
    <PickElementIcon size={12} className="text-text-subtle" />
    <span className="text-text-default">Click an element to attach it to your next message</span>
    <button
      type="button"
      onClick={onCancel}
      className="text-text-subtle hover:text-text-strong ml-auto cursor-default"
    >
      Cancel <span className="text-text-faint">esc</span>
    </button>
  </div>
);

/** Pick mode in the shown tab: the pick goes to the session's composer as a chip. */
const pickIn = (props: BrowserPaneProps, bar: BarView) => {
  const { hostKey, workspaceId, sessionId } = props;
  const at = { hostKey, sessionId };

  const start = async (tabId: BrowserTabId) => {
    const attempt = startPick(at, tabId);

    // The bar refuses a pick in a tab an agent drives: main is never asked.
    if (attempt === null) return;
    const result = await polaris().request("browser.pick", onTab(at, tabId));

    stepBar(at, { type: "pick.end", attempt });

    if (result.ok && result.value !== null)
      await attachPick({ hostKey, workspaceId, sessionId }, result.value);
  };

  const cancel = () => stepBar(at, { type: "pick.cancel" });

  return {
    cancel,
    toggle: () => {
      if (bar.picking) cancel();
      else if (bar.tab !== null) void start(bar.tab.tabId);
    },
  };
};

export const BrowserPane = (props: BrowserPaneProps) => {
  const { hostKey, workspaceId, sessionId, harness, hostLabel, canAttach } = props;
  const { tabs } = useBrowserUi(browserKey(hostKey, sessionId));
  const area = useRef<HTMLDivElement>(null);
  const covered = useOverlayOpen();
  const at = { hostKey, sessionId };
  const pane = paneOf(tabs);
  const bar = barOf(useBar(at), pane);
  const pick = pickIn(props, bar);

  useBrowserPlacement(area, at, covered);

  // Tabs listed: the strip shows, whether one is active yet or not.
  const strip = PaneView.$is("Settling")(pane) || PaneView.$is("Showing")(pane);

  const shown = PaneView.$match(pane, {
    NotReady: () => null,
    Settling: () => null,
    Empty: () => (
      <OutputEmpty
        testId="browser-empty"
        title="Open a host address, like localhost:3000"
        fact={`Host addresses load from ${hostLabel}; other URLs from this Mac.`}
      />
    ),
    Showing: () => null,
  });

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-testid="browser">
      {!strip ? null : (
        <div className="flex h-9 shrink-0 items-center gap-0.5 overflow-hidden px-2 pt-1">
          {tabs.tabs.map((tab) => (
            <TabButton
              key={tab.tabId}
              tab={tab}
              active={tab.tabId === tabs.active}
              harness={harness}
              target={at}
            />
          ))}
          <IconButton
            size="sm"
            label="New tab"
            icon={<PlusIcon size={14} />}
            onClick={() => stepBar(at, { type: "add" })}
          />
        </div>
      )}
      <Toolbar bar={bar} at={at} pick={canAttach ? pick : null} workspaceId={workspaceId} />
      {bar.tab?.agentDriving === true ? <Driving tab={bar.tab} harness={harness} /> : null}
      {bar.picking ? <Picking onCancel={pick.cancel} /> : null}
      <div ref={area} className="border-hairline relative min-h-0 flex-1 border-t">
        {shown}
      </div>
    </div>
  );
};
