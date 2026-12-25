/**
 * A session's Browser in a window of its own (DESIGN.md, Browser): the tabs are the title bar,
 * then the toolbar, then the page at the window's full width. Main says whose it is.
 */
import { BringBackIcon, IconButton, PickElementIcon, TooltipProvider } from "@polaris/ui";
import { useEffect, useState } from "react";
import type { BrowserBarKey, BrowserWindowView } from "../../../../shared/browserContract.ts";
import { clientPlatform, type ClientPlatform } from "../../../../shared/platform.ts";
import { applyAppearance } from "../../../appearance.ts";
import { polaris } from "../../bridge.ts";
import { stepBar } from "../bar.ts";
import { BrowserEmpty } from "../BrowserPane.tsx";
import { useBrowserFeed } from "../feed.ts";
import { BrowserBody, TabStrip, useBrowserView } from "../parts.tsx";

/** Room for the native buttons over the tab strip: traffic lights, or Windows' caption buttons. */
const BAR_SIDES: Readonly<Record<ClientPlatform, string>> = {
  darwin: "pl-[84px] pr-3",
  win32: "pl-2 pr-[150px]",
  linux: "pl-2 pr-3",
};

/** How long "Attached" stays under the toolbar. */
const ATTACHED_MS = 4000;

const Attached = () => (
  <div
    className="border-hairline bg-surface-sunken text-caption text-text-default flex h-7 shrink-0 items-center gap-2 border-b px-3"
    role="status"
    data-testid="browser-attached"
  >
    <PickElementIcon size={12} className="text-text-subtle" />
    Attached to your next message in Polaris
  </div>
);

/** Counts ⌘L, and opens the bar for a new tab on ⌘T; each press is acted on once. */
const useBarKey = (at: Parameters<typeof stepBar>[0], barKey: BrowserBarKey | null) => {
  const { hostKey, sessionId } = at;
  const press = barKey?.press ?? 0;
  const key = barKey?.key ?? null;

  useEffect(() => {
    if (press > 0 && key === "newTab") stepBar({ hostKey, sessionId }, { type: "add" });
  }, [press, key, hostKey, sessionId]);

  return key === "address" ? press : 0;
};

export const BrowserWindow = ({ shown }: { readonly shown: BrowserWindowView }) => {
  const { hostKey, sessionId, workspaceId, about, barKey } = shown;
  const at = { hostKey, sessionId };
  const view = useBrowserView(at);
  const addressPress = useBarKey(at, barKey);
  const [picked, setPicked] = useState<number | null>(null);

  useBrowserFeed(hostKey, sessionId, () => undefined);

  useEffect(() => {
    if (picked === null) return undefined;
    const timer = setTimeout(() => setPicked(null), ATTACHED_MS);

    return () => clearTimeout(timer);
  }, [picked]);

  return (
    <div className="flex h-full min-h-0 flex-col" data-testid="browser-window">
      <header
        className={`app-drag bg-ground flex h-11 shrink-0 items-center gap-3 ${BAR_SIDES[clientPlatform()]}`}
      >
        <div className="flex min-w-0 flex-1 items-center gap-0.5 overflow-hidden [&_button]:[-webkit-app-region:no-drag]">
          {view.listed ? <TabStrip view={view} at={at} harness={about.harness} /> : null}
        </div>
        <span
          className="text-caption text-text-subtle max-w-[32%] shrink-0 truncate"
          title={about.sessionTitle}
          data-testid="browser-window-session"
        >
          {about.sessionTitle}
        </span>
      </header>
      <BrowserBody
        view={view}
        at={at}
        workspaceId={workspaceId}
        harness={about.harness}
        onPicked={about.canAttach ? () => setPicked((n) => (n ?? 0) + 1) : null}
        addressPress={addressPress}
        notice={picked !== null ? <Attached /> : null}
        end={
          <IconButton
            size="sm"
            label="Bring back to Output"
            icon={<BringBackIcon size={14} />}
            onClick={() => void polaris().request("browser.bringBack", at)}
            data-testid="browser-bring-back"
          />
        }
        empty={<BrowserEmpty hostLabel={about.hostLabel} />}
      />
    </div>
  );
};

/** Follows `browser.window`: which session this is, how it looks, and keys pressed over the page. */
export const WindowRoot = () => {
  const [shown, setShown] = useState<BrowserWindowView | null>(null);

  useEffect(() => {
    return polaris().subscribe(
      "browser.window",
      {},
      {
        items: (views) => {
          const last = views.at(-1);

          if (last === undefined) return;
          applyAppearance(last.appearance);
          setShown(last);
        },
      }
    );
  }, []);

  return shown === null ? null : (
    <TooltipProvider>
      <BrowserWindow shown={shown} />
    </TooltipProvider>
  );
};
