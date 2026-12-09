/**
 * The preview pane's contents for the focused row: the Lead preview, a session's request and
 * approving in place. Owned by V (ENG-1360); empty until V fills it.
 */
import type { MissionItem } from "../model/types.ts";

export interface PreviewProps {
  readonly item: MissionItem | null;
  /** Closes Mission Control after an action that leaves it. */
  readonly onClose: () => void;
}

export const Preview = (_props: PreviewProps) => null;
