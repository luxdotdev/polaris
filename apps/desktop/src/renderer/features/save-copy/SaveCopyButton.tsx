/**
 * The Editor breadcrumbs' save button (Paper DL1): a 28px icon button, only for a file on a
 * remote Host, whose tooltip names the action, ⇧⌘S, and where the file comes from with its size.
 */
import { Button, DownloadIcon, Kbd, Tooltip, TooltipContent, TooltipTrigger } from "@polaris/ui";
import { useState } from "react";
import { commandShortcut } from "../../../shared/keymap.ts";
import { formatSize } from "../attachments/model.ts";
import { polaris } from "../bridge.ts";
import { saveCopyLabel, startSaveFor, useHostView } from "./target.ts";

export interface SaveCopyButtonProps {
  readonly hostKey: string;
  readonly path: string;
}

/** The file's size, read from its Host the first time the tooltip opens. */
const useSizeOnOpen = (hostKey: string, path: string) => {
  const [size, setSize] = useState<{ readonly path: string; readonly bytes: number } | null>(null);

  const load = () => {
    if (size?.path === path) return;
    void polaris()
      .request("files.stat", { hostKey, path })
      .then((result) => result.ok && setSize({ path, bytes: result.value.size }))
      .catch(() => undefined);
  };

  return { bytes: size?.path === path ? size.bytes : null, load };
};

export const SaveCopyButton = ({ hostKey, path }: SaveCopyButtonProps) => {
  const host = useHostView(hostKey);
  const start = startSaveFor(host, path, "file");
  const { bytes, load } = useSizeOnOpen(hostKey, path);

  if (start === null || host === undefined) return null;
  const label = saveCopyLabel();
  const from = bytes === null ? `From ${host.label}` : `From ${host.label} · ${formatSize(bytes)}`;

  return (
    <Tooltip onOpenChange={(open) => open && load()}>
      <TooltipTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          data-testid="save-copy-button"
          onClick={start}
        >
          <DownloadIcon size={16} />
        </Button>
      </TooltipTrigger>
      {/* Aligned to the button's end: the breadcrumbs' right edge would clip the shortcut. */}
      <TooltipContent
        align="end"
        collisionPadding={8}
        className="h-auto max-w-none flex-col items-start gap-0.5 py-1.5"
      >
        <span className="flex items-center gap-2 whitespace-nowrap">
          {label}
          <Kbd variant="plain" className="shrink-0">
            {commandShortcut("editor.saveCopy")}
          </Kbd>
        </span>
        <span className="text-text-subtle whitespace-nowrap">{from}</span>
      </TooltipContent>
    </Tooltip>
  );
};
