/**
 * Where ↵ (`enter`) or ⌘↵ (`queue`) takes the session composer's draft. A `/btw` question goes
 * to the Aside before anything is steered, queued or sent, whatever the Session State.
 */
export type SendRoute =
  | { readonly kind: "elsewhere" }
  | { readonly kind: "shell" }
  | { readonly kind: "aside"; readonly question: string }
  | { readonly kind: "turn" };

export const sendRoute = (
  draft: {
    /** Another surface owns the composer (a Lead's Task), on ↵ only. */
    readonly elsewhere: boolean;
    readonly shell: boolean;
    /** `asideQuestion` of the draft: null unless it leads with a listed `/btw`. */
    readonly aside: string | null;
  },
  key: "enter" | "queue"
): SendRoute => {
  if (key === "enter" && draft.elsewhere) return { kind: "elsewhere" };

  if (draft.shell) return { kind: "shell" };

  return draft.aside === null ? { kind: "turn" } : { kind: "aside", question: draft.aside };
};
