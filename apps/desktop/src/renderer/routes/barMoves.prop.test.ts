import { expect } from "bun:test";
import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/bun";
import { moveWorkspace, orderWorkspaces } from "@polaris/protocol";
import { placeBefore } from "./barMoves.ts";
import { hostModel } from "./fixtures.testing.ts";

const move = gen.tuple(gen.int({ min: 0, max: 5 }), gen.int({ min: 0, max: 5 }));

const prOptions = process.env.PBT_PROFILE === "nightly" ? {} : { seed: 0x1736n };

propTest(
  "any run of moves lands each item where it was dropped on screen, and disturbs nothing else",
  prOptions,
  property(
    gen.array(gen.constantFrom(true, false), { minLength: 1, maxLength: 6 }),
    gen.array(move, { minLength: 1, maxLength: 5 }),
    (shown, moves) => {
      const model = hostModel(shown.map((pinned, i) => ({ id: `w${i}`, hidden: !pinned })));
      const workspaces = new Map(model.workspaces);

      const listed = () => orderWorkspaces(workspaces.values());
      const onScreen = () => listed().flatMap((w) => (w.hidden ? [] : [w.id]));

      for (const [pick, drop] of moves) {
        const visible = onScreen();
        const moved = listed().find((w) => w.id === visible[pick % Math.max(1, visible.length)]);

        if (moved === undefined) return;

        const to = drop % Math.max(1, visible.length);
        const order = listed().map((w) => w.id);
        const before = placeBefore({ order, visible, moved: moved.id, to });

        if (before === undefined) continue;

        for (const w of moveWorkspace(workspaces.values(), moved, before)) workspaces.set(w.id, w);

        expect(onScreen()[to], "lands-at").toBe(moved.id);
        expect(
          listed().flatMap((w) => (w.id === moved.id ? [] : [w.id])),
          "others-keep-their-order"
        ).toEqual(order.filter((id) => id !== moved.id));
      }
    }
  )
);
