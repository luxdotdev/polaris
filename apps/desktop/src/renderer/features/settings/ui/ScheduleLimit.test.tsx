import "../../../test/dom.testing.ts";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, test } from "bun:test";
import type { Result } from "../../../../shared/api.ts";
import { installFakeBridge } from "../../../test/bridge.testing.ts";
import { standInBridge } from "../../bridge.ts";
import { ScheduleLimitCard } from "./ScheduleLimit.tsx";

afterEach(() => {
  cleanup();
  standInBridge(null);
});

const mount = async () => {
  const bridge = installFakeBridge();

  bridge.answerOk("schedules.hostSettings", { agentLimit: 10, timeReader: null });
  bridge.answerOk("schedules.setAgentLimit", null);

  render(<ScheduleLimitCard hostKey="studio" />);
  await waitFor(() => screen.getByTestId("schedule-limit-card"));

  return bridge;
};

const label = "Active schedules agents may hold";

test("the stepper writes the host's agent limit", async () => {
  const bridge = await mount();

  await act(async () => {
    fireEvent.click(screen.getByLabelText(`Increase ${label}`));
  });

  expect(bridge.sent("schedules.setAgentLimit")).toEqual([{ hostKey: "studio", limit: 11 }]);
  expect(screen.getByLabelText(label).textContent).toContain("11");
});

test("a refused change shows until the host refuses it, then its own value", async () => {
  const bridge = await mount();
  const refusal = Promise.withResolvers<Result<null>>();

  bridge.answer("schedules.setAgentLimit", () => refusal.promise);
  await act(async () => {
    fireEvent.click(screen.getByLabelText(`Decrease ${label}`));
  });

  expect(bridge.sent("schedules.setAgentLimit")).toEqual([{ hostKey: "studio", limit: 9 }]);
  expect(screen.getByLabelText(label).textContent).toContain("9");

  await act(async () => {
    refusal.resolve({ ok: false, error: { code: "Forbidden", message: "only the user" } });
  });
  expect(screen.getByLabelText(label).textContent).toContain("10");
});
