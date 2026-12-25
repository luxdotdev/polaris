/**
 * Hovers every mark of one chart per kind in real Chrome (ENG-1847): the tooltip has to name the
 * mark under the pointer and point within a few pixels of it. happy-dom has no layout to test this.
 */
import { Schema } from "effect";
import type { Browser } from "playwright-core";

/** How far the tooltip may point from the pointer; bars grouped side by side share one tooltip. */
const NEAR = 12;

/** Each chart's config, as the script text an agent would write; `set` is a dataset. */
const CONFIGS = {
  // Lengths out of row order, so the nearest bar by x is another row's.
  "sideways bars": `{ type: "bar", data: { labels, datasets: [set([90, 12, 55, 30])] },
    options: { indexAxis: "y" } }`,
  "sideways stacked bars": `{ type: "bar",
    data: { labels, datasets: [set([70, 12, 40, 30]), set([5, 60, 9, 44])] },
    options: { indexAxis: "y", scales: { x: { stacked: true }, y: { stacked: true } } } }`,
  "upright bars": `{ type: "bar", data: { labels, datasets: [set([90, 12, 55, 30])] } }`,
  "lines far apart": `{ type: "line",
    data: { labels, datasets: [set([90, 95, 92, 97]), set([5, 8, 2, 6])] } }`,
  "own interaction": `{ type: "bar", data: { labels, datasets: [set([90, 12, 55, 30])] },
    options: { indexAxis: "y", interaction: { mode: "index", intersect: false } } }`,
  scatter: `{ type: "scatter", data: { datasets: [
    set([{ x: 1, y: 2 }, { x: 5, y: 9 }]), set([{ x: 1, y: 9 }, { x: 5, y: 1 }])] } }`,
  doughnut: `{ type: "doughnut", data: { labels, datasets: [set([5, 3, 2, 6])] } }`,
  radar: `{ type: "radar", data: { labels, datasets: [set([5, 3, 2, 6])] } }`,
};

const fragment = (config: string) =>
  `<div id="c" style="height:240px"></div><script>
  const labels = ["Ada", "Bo", "Cleo", "Dov"];
  const set = (data) => ({ label: "Count", data });
  const chart = pv.chart("#c", ${config});
</script>`;

/** Each mark's centre, and a point near a bar's base, where another row's end can be nearer. */
const MARKS = `(() => {
  const box = chart.canvas.getBoundingClientRect();
  return chart.data.datasets.flatMap((_, dataset) =>
    chart.getDatasetMeta(dataset).data.flatMap((mark, index) => {
      const centre = mark.getCenterPoint();
      const at = [centre];
      if (mark.base !== undefined)
        at.push(mark.horizontal
          ? { x: mark.base + (mark.x - mark.base) * 0.1, y: centre.y }
          : { x: centre.x, y: mark.base + (mark.y - mark.base) * 0.1 });
      return at.map((p) => ({ dataset, index, x: box.left + p.x, y: box.top + p.y }));
    }));
})()`;

/** An arc or a spoke anchors its own tooltip, so only which mark it names is checked. */
const ROUND = new Set(["doughnut", "radar"]);

const Marks = Schema.Array(
  Schema.Struct({
    dataset: Schema.Number,
    index: Schema.Number,
    x: Schema.Number,
    y: Schema.Number,
  })
);

const Tip = Schema.Struct({ named: Schema.Boolean, away: Schema.Number });

const tipAt = (mark: (typeof Marks.Type)[number]) => `new Promise((done) =>
  requestAnimationFrame(() => requestAnimationFrame(() => {
    const box = chart.canvas.getBoundingClientRect();
    const tip = chart.tooltip;
    const named = tip.opacity > 0 && (tip.dataPoints || []).some(
      (p) => p.datasetIndex === ${mark.dataset} && p.dataIndex === ${mark.index});
    const away = Math.hypot(box.left + tip.caretX - ${mark.x}, box.top + tip.caretY - ${mark.y});
    done({ named, away: Number.isFinite(away) ? away : 9999 });
  })))`;

export interface HoverResult {
  readonly kind: string;
  readonly problems: ReadonlyArray<string>;
}

const hoverOne = async (browser: Browser, kind: string, document: string): Promise<HoverResult> => {
  const page = await browser.newPage({ viewport: { width: 728, height: 400 } });
  const problems: Array<string> = [];

  await page.setContent(document);
  await page.waitForFunction("chart.chartArea && chart.chartArea.width > 0");

  const marks = Schema.decodeUnknownSync(Marks)(await page.evaluate(MARKS));

  if (marks.length === 0) problems.push("no marks");

  for (const mark of marks) {
    await page.mouse.move(mark.x, mark.y);
    const tip = Schema.decodeUnknownSync(Tip)(await page.evaluate(tipAt(mark)));
    const name = `mark ${mark.dataset}/${mark.index}`;

    if (!tip.named) problems.push(`${name}: the tooltip is another mark's`);
    else if (tip.away > NEAR && !ROUND.has(kind))
      problems.push(`${name}: the tooltip points ${Math.round(tip.away)}px away`);
  }

  await page.close();

  return { kind, problems };
};

export const hoverCharts = (
  browser: Browser,
  doc: (html: string) => string
): Promise<ReadonlyArray<HoverResult>> =>
  Promise.all(
    Object.entries(CONFIGS).map(([kind, config]) => hoverOne(browser, kind, doc(fragment(config))))
  );
