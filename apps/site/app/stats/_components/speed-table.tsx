import { compact, seconds, usd } from "../../../lib/stats/format";
import type { ModelSpeed } from "../../../lib/stats/types";

const num = "text-text-strong py-2.5 text-right font-mono text-[12px] leading-4 tabular-nums";

const head = "text-site-kicker py-2 text-[12px] leading-4 font-regular";

/** Speed and spend by Model (Paper T3); scrolls sideways on a phone. */
export function SpeedTable({
  rows,
  modelName,
  harnessName,
  colourOf,
}: {
  readonly rows: ReadonlyArray<ModelSpeed>;
  readonly modelName: (key: string) => string;
  readonly harnessName: (kind: string) => string;
  readonly colourOf: (key: string) => string;
}) {
  return (
    <div className="-mx-5 overflow-x-auto px-5 lg:mx-0 lg:px-0">
      <table className="w-full min-w-[720px] border-collapse">
        <thead>
          <tr className="border-b border-[#BCD3FF1A]">
            <th scope="col" className={`${head} text-left`}>
              Model
            </th>
            <th scope="col" className={`${head} w-36 text-left`}>
              Harness
            </th>
            <th scope="col" className={`${head} w-28 text-right`}>
              Tokens / s
            </th>
            <th scope="col" className={`${head} w-28 text-right`}>
              First token
            </th>
            <th scope="col" className={`${head} w-24 text-right`}>
              Turns
            </th>
            <th scope="col" className={`${head} w-28 text-right`}>
              Est. spend
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.group}>
              <th scope="row" className="font-regular py-2.5 text-left">
                <span className="flex items-center gap-2">
                  <span
                    aria-hidden
                    className="size-2 shrink-0 rounded-[2px]"
                    style={{ background: colourOf(row.group) }}
                  />
                  <span className="text-text-strong text-[13px] leading-4 whitespace-nowrap">
                    {modelName(row.group)}
                  </span>
                </span>
              </th>
              <td className="text-site-muted py-2.5 text-[13px] leading-4">
                {harnessName(row.harness)}
              </td>
              <td className={num}>
                {row.tokensPerSec === null ? "—" : Math.round(row.tokensPerSec)}
              </td>
              <td className={num}>{row.ttftMs === null ? "—" : seconds(row.ttftMs)}</td>
              <td className={num}>{compact(row.turns)}</td>
              <td className={num}>{row.spendUsd === null ? "—" : usd(row.spendUsd)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
