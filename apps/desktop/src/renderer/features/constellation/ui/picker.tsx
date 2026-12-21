/**
 * The header's selector (DESIGN.md, Constellation, Selector): the shown Constellation's name,
 * dithered while it works, opening a plain menu of every one this session leads or led.
 */
import type { HarnessKind } from "@polaris/protocol";
import {
  Button,
  ChevronDownIcon,
  Dither,
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@polaris/ui";
import type { LedConstellation } from "../hooks.ts";
import { isWorking } from "../model/index.ts";

export interface PickerProps {
  /** In the menu's order: live first, then the rest, newest first. */
  readonly led: ReadonlyArray<LedConstellation>;
  readonly shownId: string;
  /** The Lead's Harness, whose hue the dither takes; null draws none. */
  readonly harness: HarnessKind | null;
  readonly onPick: (id: string) => void;
}

const Working = ({ harness }: { readonly harness: HarnessKind | null }) =>
  harness === null ? null : <Dither hue={harness} size={10} moving intensity={0.9} />;

/** Hidden with a single Constellation: the header already names it. */
export const pickerShows = (led: PickerProps["led"], shownId: string) =>
  led.length >= 2 && led.some((c) => c.id === shownId);

export const ConstellationPicker = ({ led, shownId, harness, onPick }: PickerProps) => {
  const shown = led.find((c) => c.id === shownId);

  if (!pickerShows(led, shownId) || shown === undefined) return null;

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          size="xs"
          variant="ghost"
          className="data-[state=open]:bg-fill-selected text-text-default max-w-56 min-w-20 shrink gap-1.5 font-normal"
          aria-label={`Constellation: ${shown.name}`}
          data-testid="constellation-picker"
        >
          {isWorking(shown.state) ? <Working harness={harness} /> : null}
          <span className="min-w-0 truncate">{shown.name}</span>
          <ChevronDownIcon size={12} className="text-text-subtle shrink-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80" data-testid="constellation-picker-menu">
        <DropdownMenuRadioGroup value={shownId} onValueChange={onPick}>
          {led.map((c) => (
            <DropdownMenuRadioItem key={c.id} value={c.id} data-testid="constellation-picker-item">
              <span className="min-w-0 flex-1 truncate">{c.name}</span>
              <span className="text-caption text-text-subtle ml-auto flex shrink-0 items-center gap-1.5">
                {isWorking(c.state) ? <Working harness={harness} /> : null}
                {c.state}
              </span>
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
};
