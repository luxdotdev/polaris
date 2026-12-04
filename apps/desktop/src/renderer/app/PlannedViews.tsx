/**
 * Exposure is a registered view (Settings → Views, the Security preset) whose screen hasn't
 * landed yet (DESIGN.md, Exposure, proposed).
 */
import { LaterMode } from "../features/empty/index.ts";

const PLANNED = {
  exposure: {
    title: "Exposure isn't built yet",
    fact: "What each service lets anyone reach without signing in will show here.",
  },
} as const;

export const PlannedView = ({ view }: { readonly view: keyof typeof PLANNED }) => (
  <main className="flex min-h-0 flex-1 flex-col">
    <LaterMode {...PLANNED[view]} />
  </main>
);
