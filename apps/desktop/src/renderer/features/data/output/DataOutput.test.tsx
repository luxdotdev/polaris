import "../../../test/dom.testing.ts";
import { TooltipProvider } from "@polaris/ui";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { createStore } from "zustand/vanilla";
import { createCommandRegistry } from "../../../routes/commands.ts";
import { createNavigation } from "../../../routes/navigation.ts";
import { AppProvider } from "../../../shell/hooks.ts";
import { type AppState, initialState } from "../../../store/store.ts";
import { wellAround } from "../../../test/wells.testing.ts";
import { DataLayer } from "../data/hooks.tsx";
import { fixtureDataApi } from "../preview/fixtureApi.ts";
import { DATA_AT } from "../preview/scene.ts";
import { fixtureWrite, fixtureWriteEntry } from "../preview/writeFixtures.ts";
import { DataOutput } from "./DataOutput.tsx";

afterEach(cleanup);

test("a write's statement sits in a flat well on the card's raised tone (ENG-1316)", () => {
  const store = createStore<AppState>(() => initialState);
  const entry = fixtureWriteEntry(fixtureWrite(), "completed");

  render(
    <AppProvider
      value={{
        connection: {
          store,
          openSession: () => () => undefined,
          setDensity: () => undefined,
          setAppearance: () => undefined,
        },
        navigation: createNavigation({ app: store, storage: null }),
        commands: createCommandRegistry({ platform: "mac" }),
      }}
    >
      <TooltipProvider>
        <DataLayer api={fixtureDataApi()}>
          <DataOutput
            {...DATA_AT}
            data={{ writes: [{ entry, approval: null }], reads: [], schema: [] }}
            turn={{ number: 5, ids: ["turn-5"] }}
          />
        </DataLayer>
      </TooltipProvider>
    </AppProvider>
  );

  expect(wellAround(screen.getByTestId("data-write-sql"))).toEqual({
    outlined: false,
    raised: true,
  });
});
