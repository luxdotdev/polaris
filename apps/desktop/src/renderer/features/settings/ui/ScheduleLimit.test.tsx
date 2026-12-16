import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { ScheduleLimitCard } from "./ScheduleLimit.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const mount = async (setOk: boolean) => {
  const bridge = installFakeBridge();

  bridge.answerOk("schedules.hostSettings", { agentLimit: 10, timeReader: null });

  if (setOk) bridge.answerOk("schedules.setAgentLimit", null);
  else bridge.refuse("schedules.setAgentLimit", { code: "Forbidden", message: "only the user" });

  render(<ScheduleLimitCard hostKey="studio" />);
  await waitFor(() => screen.getByTestId("schedule-limit-card"));

  return bridge;
};

const label = "Active schedules agents may hold";

test("the stepper writes the host's agent limit", async () => {
  const bridge = await mount(true);

  await act(async () => {
    fireEvent.click(screen.getByLabelText(`Increase ${label}`));
    await Bun.sleep(10);
  });

  expect(bridge.sent("schedules.setAgentLimit")).toEqual([{ hostKey: "studio", limit: 11 }]);
  expect(screen.getByLabelText(label).textContent).toContain("11");
});

test("a refused change goes back to the host's value", async () => {
  await mount(false);

  await act(async () => {
    fireEvent.click(screen.getByLabelText(`Decrease ${label}`));
    await Bun.sleep(10);
  });

  expect(screen.getByLabelText(label).textContent).toContain("10");
});
