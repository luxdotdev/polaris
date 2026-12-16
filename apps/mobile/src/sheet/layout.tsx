/** Splits a sheet's children into the pinned header and footer and the body that scrolls. */
import { Children, isValidElement, type ReactNode } from "react";
import { SheetHeader, StatusFooter } from "./parts.tsx";

export interface SheetSections {
  readonly header: ReactNode[];
  readonly body: ReactNode[];
  readonly footer: ReactNode[];
}

export const sections = (children: ReactNode): SheetSections => {
  const header: ReactNode[] = [];
  const body: ReactNode[] = [];
  const footer: ReactNode[] = [];

  for (const child of Children.toArray(children)) {
    if (isValidElement(child) && child.type === SheetHeader) header.push(child);
    else if (isValidElement(child) && child.type === StatusFooter) footer.push(child);
    else body.push(child);
  }

  return { header, body, footer };
};
