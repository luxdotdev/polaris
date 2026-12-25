/**
 * The composer's attachment row: a chip per staged file (a thumbnail for images, the name in mono,
 * the size); an element picked in the Browser is one chip for its screenshot and note. A chip opens
 * its file in the viewer and its × removes it. Then what is still on its way to the Host.
 */
import { Chip, CloseIcon, cn, PickElementIcon } from "@polaris/ui";
import { type ReactNode, useRef, useState } from "react";
import type { StagedAttachment } from "../../session/state.ts";
import {
  type AttachmentChip,
  chipsOf,
  formatSize,
  pickTitle,
  type Upload,
  uploadLine,
} from "../model.ts";
import { thumbnailOf } from "../useUploads.ts";
import { AttachmentViewer, type ViewedAttachment } from "./AttachmentViewer.tsx";

export interface AttachmentTrayProps {
  /** The Host the files are staged on. */
  readonly hostKey: string;
  readonly attachments: ReadonlyArray<StagedAttachment>;
  readonly uploads: ReadonlyArray<Upload>;
  readonly onRemove: (attachment: StagedAttachment) => void;
  /** Focuses the prompt, its caret where it was: where focus goes once a chip is gone. */
  readonly focusPrompt: () => void;
}

type StagedChip = AttachmentChip<StagedAttachment>;

const Thumb = ({ id }: { readonly id: string }) => {
  const src = thumbnailOf(id);

  return src === null ? null : (
    <img
      src={src}
      alt=""
      className="border-hairline size-4 shrink-0 rounded-[3px] border object-cover"
    />
  );
};

/** What a chip opens: its file, or a pick's screenshot under the element's name; null for neither. */
const viewedOf = (chip: StagedChip): ViewedAttachment | null => {
  if (chip.pick === null) return chip.first;

  return chip.image === null ? null : { ...chip.image, name: chip.pick.selector };
};

/** What the two buttons are called after, and the chip's tooltip. */
const wordsOf = ({ first, pick }: StagedChip) =>
  pick === null
    ? { name: first.name, title: `${first.name} · ${formatSize(first.size)} · staged on the host` }
    : { name: `the picked element ${pick.selector}`, title: pickTitle(pick) };

const Label = ({ chip: { first, pick, image } }: { readonly chip: StagedChip }) => (
  <>
    {pick !== null && image === null ? (
      <PickElementIcon size={12} className="text-text-subtle shrink-0" />
    ) : (
      <Thumb id={(image ?? first).id} />
    )}
    <span className="text-micro font-regular max-w-48 truncate font-mono">
      {pick === null ? first.name : pick.selector}
    </span>
    {pick === null ? (
      <span className="text-micro text-text-subtle tabular">{formatSize(first.size)}</span>
    ) : (
      <span className="text-micro text-text-subtle max-w-32 truncate font-mono">{pick.html}</span>
    )}
  </>
);

const PART =
  "focus-visible:ring-starlight flex h-full cursor-default items-center focus-visible:ring-2 focus-visible:outline-none";

const LABEL = "rounded-l-control min-w-0 gap-1.5 pr-1 pl-1.5";

const TrayChip = ({
  chip,
  onOpen,
  onRemove,
}: {
  readonly chip: StagedChip;
  readonly onOpen: ((from: HTMLElement) => void) | null;
  readonly onRemove: () => void;
}) => {
  const { name, title } = wordsOf(chip);
  const label: ReactNode = <Label chip={chip} />;

  return (
    <Chip asChild variant="source" className="bg-fill-selected max-w-full gap-0 p-0">
      <span data-testid={chip.pick === null ? "attachment-file" : "attachment-pick"}>
        {onOpen === null ? (
          <span title={title} className={cn(PART, LABEL)}>
            {label}
          </span>
        ) : (
          <button
            type="button"
            title={title}
            aria-label={`Open ${name}`}
            onClick={(event) => onOpen(event.currentTarget)}
            className={cn(PART, LABEL, "hover:bg-hairline")}
          >
            {label}
          </button>
        )}
        <button
          type="button"
          title="Remove"
          aria-label={`Remove ${name}`}
          onClick={onRemove}
          className={cn(
            PART,
            "rounded-r-control text-text-subtle hover:bg-hairline hover:text-text-default w-6 shrink-0 justify-center"
          )}
        >
          <CloseIcon size={10} />
        </button>
      </span>
    </Chip>
  );
};

export const AttachmentTray = ({
  hostKey,
  attachments,
  uploads,
  onRemove,
  focusPrompt,
}: AttachmentTrayProps) => {
  const [openKey, setOpenKey] = useState<string | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const chips = chipsOf(attachments);
  const open = chips.find((chip) => chip.key === openKey);
  const viewed = open === undefined ? null : viewedOf(open);
  const line = uploadLine(uploads);

  // Removed or sent while open: it closes, and a refused send that brings the file back leaves it so.
  if (openKey !== null && open === undefined) setOpenKey(null);

  const remove = (chip: StagedChip) => {
    chip.files.forEach(onRemove);
    focusPrompt();
  };

  return (
    <>
      {chips.length === 0 && line === null ? null : (
        <div className="flex flex-wrap items-center gap-1.5" data-testid="attachments">
          {chips.map((chip) => (
            <TrayChip
              key={chip.key}
              chip={chip}
              onOpen={
                viewedOf(chip) === null
                  ? null
                  : (from) => {
                      opener.current = from;
                      setOpenKey(chip.key);
                    }
              }
              onRemove={() => remove(chip)}
            />
          ))}
          {line === null ? null : (
            <span className="text-caption text-text-subtle" role="status" data-testid="uploading">
              {line}
            </span>
          )}
        </div>
      )}
      {viewed === null ? null : (
        <AttachmentViewer
          key={viewed.id}
          hostKey={hostKey}
          attachment={viewed}
          onClose={() => setOpenKey(null)}
          returnFocus={() =>
            opener.current?.isConnected === true ? opener.current.focus() : focusPrompt()
          }
        />
      )}
    </>
  );
};
