/**
 * Where ↵ (`enter`) or ⌘↵ (`queue`) takes the session composer's draft. A `/btw` question goes
 * to the Aside before anything is steered, queued or sent, or handed to another owner of the
 * composer, whatever the Session State; where another surface owns the composer it's refused.
 */
export type SendRoute =
  | { readonly kind: "elsewhere" }
  | { readonly kind: "shell" }
  | { readonly kind: "aside"; readonly question: string }
  /** `/btw` while another surface owns the composer (a Lead's Task): kept, with why. */
  | { readonly kind: "aside-elsewhere" }
  | { readonly kind: "turn" };

export const sendRoute = (
  draft: {
    /** Another surface owns the composer (a Lead's Task). */
    readonly elsewhere: boolean;
    readonly shell: boolean;
    /** `asideQuestion` of the draft: null unless it leads with `/btw`. */
    readonly aside: string | null;
  },
  key: "enter" | "queue"
): SendRoute => {
  if (draft.aside !== null)
    return draft.elsewhere ? { kind: "aside-elsewhere" } : { kind: "aside", question: draft.aside };

  if (key === "enter" && draft.elsewhere) return { kind: "elsewhere" };

  return draft.shell ? { kind: "shell" } : { kind: "turn" };
};
