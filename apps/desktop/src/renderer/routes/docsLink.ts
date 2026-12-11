/** Docs links prepare the ordinary new-session composer; only its Send starts a session. */
import { findDoc } from "@polaris/docs/pages";
import type { EnsureWorkspace } from "../features/onboarding/ensureWorkspace.ts";
import { patchSessionUi, uiKey } from "../features/session/state.ts";
import type { Navigation } from "./navigation.ts";
import type { NavState } from "./selection.ts";

const samePlace = (a: NavState, b: NavState) =>
  a.hostKey === b.hostKey &&
  a.workspaceId === b.workspaceId &&
  a.sessionId === b.sessionId &&
  a.pane === b.pane &&
  a.mode === b.mode &&
  a.settings === b.settings &&
  a.shared === b.shared &&
  a.newSessionAsks === b.newSessionAsks;

export const createDocsLinkOpener =
  (navigation: Navigation, ensureHome: EnsureWorkspace, message: (text: string) => void) =>
  async (slug: string, hostKey: string, isCurrent: () => boolean) => {
    const doc = findDoc(slug)?.page;

    if (doc === undefined) return;
    const before = navigation.store.getState();
    const home = await ensureHome(hostKey);

    // Workspace registration may finish after another link or a user's navigation.
    if (!isCurrent() || !samePlace(navigation.store.getState(), before)) return;

    if (!home.ok) {
      message(home.reason);

      return;
    }

    const draft = `I have a question about the Polaris docs page '${doc.title}' (https://polaris.lux.dev/docs/${doc.slug}.md): `;

    patchSessionUi(uiKey(hostKey, `new:${home.workspaceId}`), (ui) =>
      ui.draft === "" || ui.draft === ui.docsPrefill?.prompt
        ? { draft, docsPrefill: { title: doc.title, prompt: draft }, docsNotice: null }
        : { docsNotice: `Kept your draft. Clear it to ask about ${doc.title}.` }
    );
    navigation.actions.startNewSessionIn(hostKey, home.workspaceId);
  };
