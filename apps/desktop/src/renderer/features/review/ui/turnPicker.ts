/**
 * The header's Turn picker and the pick the Review shows (09-5): one decision, so the diff,
 * the Schema Diff and Route timings are narrowed only to a Turn the picker shows as checked.
 */
import { pickerOptions, type ReviewTurn, type TurnPick } from "../data/source.ts";

export interface TurnOption {
  readonly value: string;
  readonly label: string;
}

export interface TurnPicker {
  /** What the Review shows: the pick, or every pending Turn when the pick names none. */
  readonly pick: TurnPick;
  readonly options: ReadonlyArray<TurnOption>;
  /** The picker is on screen; always while one Turn is picked, so it can be widened. */
  readonly shown: boolean;
  /** The checked option's value. */
  readonly value: string;
}

const ALL: TurnPick = { kind: "all" };

const allOption = (pending: ReadonlyArray<ReviewTurn>): TurnOption => ({
  value: "all",
  label: `All ${pending.length} ${pending.length === 1 ? "turn" : "turns"}`,
});

/** Every pending Turn: the picker shows only when there is more than one to choose from. */
const everyTurn = (pending: ReadonlyArray<ReviewTurn>): TurnPicker => ({
  pick: ALL,
  options: pickerOptions(pending),
  shown: pending.length > 1,
  value: "all",
});

/** A picked Turn outside the latest pending ones (accepted, older, opened from Data) joins them. */
const withPicked = (pending: ReadonlyArray<ReviewTurn>, picked: ReviewTurn) => {
  const listed = pending.length > 1 ? pickerOptions(pending).slice(0, -1) : [];

  if (listed.some((o) => o.value === picked.id)) return listed;
  const numbers = new Map<string, number>(pending.map((t) => [t.id, t.number]));

  return [...listed, { value: picked.id, label: `${picked.number}` }].toSorted(
    (a, b) => (numbers.get(a.value) ?? picked.number) - (numbers.get(b.value) ?? picked.number)
  );
};

export const turnPickerOf = (
  pick: TurnPick,
  turns: ReadonlyArray<ReviewTurn>,
  pending: ReadonlyArray<ReviewTurn>
): TurnPicker => {
  if (pick.kind === "all") return everyTurn(pending);
  const picked = turns.find((t) => t.id === pick.turnId);

  // A Turn the session no longer has can't be shown or checked: back to every Turn.
  if (picked === undefined) return everyTurn(pending);

  return {
    pick,
    options: [...withPicked(pending, picked), allOption(pending)],
    shown: true,
    value: picked.id,
  };
};
