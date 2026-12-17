/** The preview of a Desktop App only command (ENG-1705): where it runs, and what the Web App has. */
import { DESKTOP_ONLY_BODY, DESKTOP_ONLY_TITLE } from "../../model/desktopOnly.ts";
import type { DesktopOnlyItem } from "../../model/types.ts";
import { Kicker } from "./parts.tsx";

export const DesktopOnlyPreviewPane = ({ item }: { readonly item: DesktopOnlyItem }) => (
  <div className="p-panel gap-panel flex flex-col" data-testid="desktop-only-preview">
    <div className="flex flex-col gap-1.5">
      <Kicker>Desktop App only</Kicker>
      <h3 className="text-heading-sm text-text-strong">{DESKTOP_ONLY_TITLE[item.feature]}</h3>
    </div>
    <p className="text-body text-text-default">{DESKTOP_ONLY_BODY}</p>
  </div>
);
