"use client";

import { compact, percent } from "../../../lib/stats/format";
import { OTHER } from "./colors";
import { Panel } from "./header";
import { useRange } from "./range";
import type { HarnessesViewData } from "./view-data";

const num = "text-text-strong py-2.5 text-right font-mono text-[12px] leading-4 tabular-nums";

const head = "text-site-kicker py-2 text-[12px] leading-4 font-regular";

/** The Harnesses view (Paper T3b): ranked by output tokens, Other last and unranked. */
export function HarnessesView({ data }: { readonly data: HarnessesViewData }) {
  const range = useRange();
  const rows = data.ranges[`${range}`];
  const title = range === 7 ? "Top Harnesses this week" : `Top Harnesses, last ${range} days`;
  const period = range === 7 ? "this week's" : `the last ${range} days'`;

  return (
    <Panel
      title={title}
      caption={`The coding agents behind ${period} agent sessions, by output tokens`}
    >
      <div className="-mx-5 overflow-x-auto px-5 lg:mx-0 lg:px-0">
        <table className="w-full min-w-[560px] border-collapse">
          <thead>
            <tr className="border-b border-[#BCD3FF1A]">
              <th scope="col" className={`${head} w-8 text-left`}>
                #
              </th>
              <th scope="col" className={`${head} text-left`}>
                Harness
              </th>
              <th scope="col" className={`${head} text-left`}>
                Top Model
              </th>
              <th scope="col" className={`${head} w-28 text-right`}>
                Output tokens
              </th>
              <th scope="col" className={`${head} w-20 text-right`}>
                Turns
              </th>
              <th scope="col" className={`${head} w-20 text-right`}>
                Reach
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row, index) => (
              <tr key={row.harness}>
                <td className="text-site-kicker py-2.5 font-mono text-[12px] leading-4">
                  {row.harness === OTHER ? "" : index + 1}
                </td>
                <th
                  scope="row"
                  className="text-text-strong font-regular py-2.5 text-left text-[13px] leading-4"
                >
                  {data.names.harnesses[row.harness] ?? OTHER}
                </th>
                <td className="text-site-muted py-2.5 text-[13px] leading-4">
                  {row.topModel === null ? "—" : (data.names.models[row.topModel] ?? row.topModel)}
                </td>
                <td className={num}>{compact(row.outputTokens)}</td>
                <td className={num}>{compact(row.turns)}</td>
                <td className={num}>{percent(row.reach)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Panel>
  );
}
