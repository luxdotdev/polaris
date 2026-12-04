/**
 * Vulnerabilities and Exposure are registered views (Settings → Views, the Security preset)
 * whose screens haven't landed yet (DESIGN.md, Vulnerabilities and Exposure, proposed).
 */
import { LaterMode } from "../features/empty/index.ts";

const PLANNED = {
  vulnerabilities: {
    title: "Vulnerabilities isn't built yet",
    fact: "Agents' sweeps and the vulnerabilities they find will show here, per workspace.",
  },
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
