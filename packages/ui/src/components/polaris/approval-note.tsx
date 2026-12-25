import type { ReactNode } from "react";

import { PixelAlertIcon } from "../../icons/pixel";
import { cn } from "../../lib/cn";

/** What an approval's text doesn't show of what it runs ("Part of this command is hidden…"). */
export function ApprovalNote({
  children,
  className,
}: {
  readonly children: ReactNode;
  readonly className?: string;
}) {
  return (
    <p
      data-slot="approval-note"
      className={cn("text-caption text-needs-you-text flex items-start gap-1.5", className)}
    >
      <PixelAlertIcon size={12} className="text-needs-you mt-0.5 shrink-0" aria-hidden />
      <span className="min-w-0 [overflow-wrap:anywhere]">{children}</span>
    </p>
  );
}
