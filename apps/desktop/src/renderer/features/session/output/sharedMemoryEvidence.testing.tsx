import { TooltipProvider } from "@polaris/ui";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, type Connection, initialState } from "../../../store/store.ts";
import type { ItemView } from "../model/items.ts";
import { groupItems } from "../model/runs.ts";
import { EntryView } from "../ui/entries.tsx";
import { syntheticMemoryTurn } from "./sharedMemory.testing.ts";

const store = createStore<AppState>(() => initialState);

const connection: Connection = {
  store,
  openSession: () => () => undefined,
  setDensity: () => undefined,
  setAppearance: () => undefined,
};

const navigation = createNavigation({ app: store, storage: null });

const commands = createCommandRegistry({ platform: "mac" });

const ctx = { hue: "claude", onOpenDiff: () => undefined } as const;

export const MemoryTranscriptEvidence = ({
  items = syntheticMemoryTurn,
}: {
  readonly items?: ReadonlyArray<ItemView>;
}) => (
  <AppProvider value={{ connection, navigation, commands }}>
    <TooltipProvider>
      <section aria-label="Synthetic transcript" className="flex min-w-0 flex-col gap-2">
        {groupItems(items).map((entry, n) => (
          <EntryView key={n} entry={entry} ctx={ctx} />
        ))}
      </section>
    </TooltipProvider>
  </AppProvider>
);
