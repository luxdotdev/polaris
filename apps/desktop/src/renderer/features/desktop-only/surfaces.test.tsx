/** Each control the Web App hides because its RPCs are Desktop App only (ENG-1705), in both Clients. */
import "../../test/dom.testing.ts";
import { act, cleanup, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { hostView } from "../../routes/fixtures.testing.ts";
import { session, sessionId, seq, turnWith } from "../../store/fixtures.testing.ts";
import { asPlain } from "../../store/plain.ts";
import { sessionKey } from "../../store/store.ts";
import { installFakeBridge } from "../../test/bridge.testing.ts";
import { actAs, CLIENTS } from "../../test/client.testing.ts";
import { AcceptAction } from "../accept/ui/AcceptAction.tsx";
import { standInBridge } from "../bridge.ts";
import { OpenInData } from "../data/write/OpenInData.tsx";
import { mountWith } from "../settings/telemetry/fixtures.testing.tsx";
import { DeveloperModeCard } from "../settings/ui/DeveloperMode.tsx";
import { SettingsPage } from "../settings/ui/SettingsPage.tsx";
import { ViewsPage } from "../settings/ui/ViewsPage.tsx";
import { useGitFacts } from "../session/output/gitStatus.ts";

beforeEach(() => {
  installFakeBridge();
});

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const LOCAL = hostView("local");

describe.each(CLIENTS)("the %s", (client) => {
  const web = client === "Web App";

  beforeEach(() => actAs(client));

  test("offers Open in Data only where there is a Data view", async () => {
    await mountWith([LOCAL], <OpenInData onOpen={() => undefined} />);

    expect(screen.queryByRole("button", { name: "Open in Data" }) === null).toBe(web);
  });

  test("offers Accept on a session's finished Turns only in the Desktop App", async () => {
    const { store } = await mountWith(
      [LOCAL],
      <AcceptAction subject={{ kind: "session", hostKey: "local", sessionId }} checkout={null} />
    );

    act(() =>
      store.setState({
        sessions: {
          [sessionKey("local", sessionId)]: {
            sequence: seq(1),
            synchronized: true,
            session: { ...asPlain(session), state: "idle" },
            pendingApprovals: [],
            turns: [
              {
                turn: turnWith({ status: "completed" }),
                items: [],
                live: new Map(),
                subagents: [],
              },
            ],
          },
        },
      })
    );

    expect(screen.queryByTestId("accept-action") === null).toBe(web);
  });

  test("Settings → Views lists only the views this Client offers, and names the rest", async () => {
    await mountWith([LOCAL], <ViewsPage />);

    expect(screen.queryByText("Data") === null).toBe(web);
    expect(screen.queryByText(/are in the Desktop App\./) === null).toBe(!web);
  });

  test("reads a session's git status only in the Desktop App", async () => {
    const bridge = installFakeBridge();

    bridge.refuse("git.status", { code: "Internal", message: "not a repository" });
    actAs(client);
    const Probe = () => <span>{useGitFacts("local", "/tmp/proof", 0).kind}</span>;

    await mountWith([LOCAL], <Probe />);
    await act(async () => undefined);

    expect(bridge.methods()).toEqual(web ? [] : ["git.status"]);
    expect(screen.getByText(web ? "unavailable" : "none")).not.toBeNull();
  });

  test("shows Developer mode's switch only in the Desktop App", async () => {
    await mountWith([LOCAL], <DeveloperModeCard />);

    expect(screen.queryByTestId("about-developer-mode") === null).toBe(web);
  });

  test("a link to Shared memory opens it in the Desktop App and says where it is in the Web App", async () => {
    await mountWith([LOCAL], <SettingsPage route={{ section: "memory", adding: false }} />);

    expect(screen.queryByText("Shared memory is in the Desktop App") === null).toBe(!web);
    expect(document.querySelector('[data-section="memory"]')).not.toBeNull();
  });
});
