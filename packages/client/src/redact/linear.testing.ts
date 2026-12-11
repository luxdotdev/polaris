import { expect } from "bun:test";

/** Under this a run is timer and GC noise; any quadratic shape takes seconds at these sizes. */
const FLOOR_MS = 200;

/** Linear work grows 4× from a quarter of the size to all of it, quadratic 16×; this splits them. */
const MAX_GROWTH = 8;

/** The median time of three runs, each on a freshly built text, so no run reuses another's string. */
const medianMs = (make: (size: number) => string, size: number, run: (text: string) => void) => {
  const times = [0, 1, 2].map(() => {
    const text = make(size);
    const started = performance.now();
    run(text);

    return performance.now() - started;
  });

  return times.sort((a, b) => a - b)[1]!;
};

/**
 * Fails when `run` grows faster than linearly from `size / 4` to `size`. A ratio, not a budget, so a
 * slow or loaded runner slows both sizes alike (ENG-1443).
 */
export const expectLinear = (
  make: (size: number) => string,
  run: (text: string) => void,
  size = 512 * 1024
) => {
  run(make(size / 4));

  const measure = () => {
    const quarter = medianMs(make, size / 4, run);
    const full = medianMs(make, size, run);

    return { full, limit: Math.max(MAX_GROWTH * quarter, FLOOR_MS), quarter };
  };

  // A load spike rarely lands twice; a quadratic fails both.
  const first = measure();
  const { full, limit, quarter } = first.full < first.limit ? first : measure();
  const growth = `${quarter.toFixed(0)} ms at ${size / 4} chars, ${full.toFixed(0)} ms at ${size}`;

  expect(full, growth).toBeLessThan(limit);
};
