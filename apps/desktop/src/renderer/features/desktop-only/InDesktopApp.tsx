/**
 * Where the Web App leaves a whole surface to the Desktop App (ENG-1705): one sentence naming it
 * and where it is, never a blank pane (DESIGN.md, empty states).
 */
import { EmptyState, PixelSparkleIcon } from "@polaris/ui";

export interface InDesktopAppProps {
  /** The surface, as the title bar or Settings names it ("Data", "Accept"). */
  readonly surface: string;
  /** One caption line of what the Web App has instead; a default when absent. */
  readonly fact?: string;
  readonly className?: string;
}

export const IN_DESKTOP_APP_FACT =
  "The Web App has agent sessions, approvals, Review and constellations.";

export const inDesktopAppTitle = (surface: string) => `${surface} is in the Desktop App`;

export const InDesktopApp = ({ surface, fact, className }: InDesktopAppProps) => (
  <EmptyState
    className={className}
    data-testid="in-desktop-app"
    icon={<PixelSparkleIcon size={24} className="text-text-strong" />}
    title={inDesktopAppTitle(surface)}
    fact={fact ?? IN_DESKTOP_APP_FACT}
  />
);
