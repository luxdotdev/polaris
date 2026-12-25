/**
 * The main window's side of popped-out Browsers (ADR 0169): hears which sessions are out, keeps
 * main told what each window shows of its session, and attaches elements picked in one.
 */
import { isKnownHarness, type SessionId } from "@polaris/protocol";
import { useEffect } from "react";
import type { BrowserAbout, BrowserAt } from "../../../shared/browserContract.ts";
import { useApp } from "../../shell/hooks.ts";
import type { AppState } from "../../store/store.ts";
import { polaris } from "../bridge.ts";
import { setBrowsersOut, useBrowsersOut } from "./out.ts";
import { attachPick } from "./pick.ts";

type Described = BrowserAt & { readonly about: BrowserAbout };

type Model = Pick<AppState, "hostModels" | "hosts" | "sharedHosts">;

/** What a window shows of its session; null until the Host has listed it. */
export const aboutOf = (
  state: Model,
  hostKey: string,
  sessionId: SessionId
): BrowserAbout | null => {
  const session = state.hostModels[hostKey]?.sessions.get(sessionId)?.session;

  const host =
    state.hosts.find((h) => h.key === hostKey) ?? state.sharedHosts.find((h) => h.key === hostKey);

  return session === undefined
    ? null
    : {
        sessionTitle: session.title || "Untitled session",
        harness: isKnownHarness(session.harness) ? session.harness : null,
        hostLabel: host?.label ?? "the host",
        canAttach: host?.status.capabilities.includes("attachments.stage") ?? false,
      };
};

/** Each popped-out session's description as JSON: stable while nothing in it changes. */
const describedIn = (out: ReadonlySet<string> | null) => (state: AppState) =>
  JSON.stringify(
    [...(out ?? [])].flatMap((key) => {
      const [hostKey = "", id = ""] = key.split("\u0000");
      // SAFETY: main named the session with its own SessionId.
      const sessionId = id as SessionId;
      const about = aboutOf(state, hostKey, sessionId);

      return about === null ? [] : [{ hostKey, sessionId, about } satisfies Described];
    })
  );

export const BrowserPopouts = () => {
  const described = useApp(describedIn(useBrowsersOut()));

  useEffect(() => {
    return polaris().subscribe(
      "browser.windows",
      {},
      {
        items: (lists) => {
          const last = lists.at(-1);

          if (last !== undefined) setBrowsersOut(last);
        },
      }
    );
  }, []);

  useEffect(() => {
    // SAFETY: `describedIn` wrote it just now, from the same type.
    for (const one of JSON.parse(described) as ReadonlyArray<Described>)
      void polaris().request("browser.describe", one);
  }, [described]);

  useEffect(() => {
    return polaris().onAppEvent((event) => {
      if (event.kind !== "browser-picked") return;
      const { hostKey, workspaceId, sessionId, result } = event;

      void attachPick({ hostKey, workspaceId, sessionId }, result);
    });
  }, []);

  return null;
};
