"use client";

import { cn, Kicker, SegmentedControl } from "@polaris/ui";
import { useState } from "react";
import { InstrumentFigure, WellBody } from "./instrument";
import { Code } from "./sdk-feed";
import { type Api, type Layer, LAYERS, type Part, PARTS } from "./sdk-surface-data";

const NOTES: Readonly<Record<Layer, string>> = {
  transports: "how bytes reach a host",
  client: "one per extension",
  feeds: "a full view, then a view per change",
  commands: "resolve when the daemon accepts",
  errors: "classes in both APIs",
};

function LayerRow({
  layer,
  selected,
  onSelect,
}: {
  readonly layer: Layer;
  readonly selected: string;
  readonly onSelect: (id: string) => void;
}) {
  return (
    <li className="flex flex-col gap-1.5 px-4 py-2.5 @[560px]:flex-row @[560px]:items-center @[560px]:gap-4">
      <span className="flex flex-col gap-0.5 @[560px]:w-44 @[560px]:shrink-0">
        <Kicker>{layer}</Kicker>
        <span className="text-caption text-text-subtle">{NOTES[layer]}</span>
      </span>
      <span className="flex flex-wrap gap-1">
        {PARTS.flatMap((part) =>
          part.layer === layer
            ? [
                <button
                  key={part.id}
                  type="button"
                  aria-pressed={part.id === selected}
                  onClick={() => onSelect(part.id)}
                  className={cn(
                    "h-7 cursor-default rounded-full px-2.5 font-mono text-[12px] leading-4",
                    "focus-visible:outline-starlight focus-visible:outline-2 focus-visible:-outline-offset-2",
                    part.id === selected
                      ? "bg-fill-selected text-text-strong"
                      : "text-text-default hover:bg-fill-hover"
                  )}
                >
                  {part.name}
                </button>,
              ]
            : []
        )}
      </span>
    </li>
  );
}

function Detail({ part, api }: { readonly part: Part; readonly api: Api }) {
  return (
    <div className="flex flex-col">
      <WellBody className="gap-1">
        <Kicker>{part.layer}</Kicker>
        <span className="text-text-strong font-mono text-[12px] leading-[18px] break-words">
          {part.signature[api]}
        </span>
      </WellBody>
      <div className="border-hairline border-t">
        <Code code={part.code[api]} />
      </div>
      <dl className="border-hairline text-caption flex flex-wrap gap-x-5 gap-y-1 border-t px-4 py-2.5">
        <div className="flex gap-1.5">
          <dt className="text-text-subtle">Grant</dt>
          <dd className="text-text-default font-mono">{part.grant}</dd>
        </div>
        <div className="flex gap-1.5">
          <dt className="text-text-subtle">Fails with</dt>
          <dd className="text-text-default font-mono">{part.fails}</dd>
        </div>
      </dl>
    </div>
  );
}

/** The SDK by layer: choose a part to see its signature and a short example in either API. */
export function SdkSurface() {
  const [selected, setSelected] = useState("host");
  const [api, setApi] = useState<Api>("promise");
  // SAFETY: `selected` only ever holds an id from PARTS, and "host" is one.
  const part = PARTS.find((p) => p.id === selected) as Part;

  return (
    <InstrumentFigure
      label="The SDK's parts by layer, each with its signature and an example"
      header={{
        title: "SDK map",
        control: (
          <SegmentedControl<Api>
            aria-label="API"
            pill
            value={api}
            onValueChange={setApi}
            options={[
              { value: "promise", label: "Promise" },
              { value: "effect", label: "Effect" },
            ]}
          />
        ),
      }}
      wells={[
        <div key="layers" className="@container">
          <ol className="divide-hairline flex flex-col divide-y py-1">
            {LAYERS.map((layer) => (
              <LayerRow key={layer} layer={layer} selected={selected} onSelect={setSelected} />
            ))}
          </ol>
        </div>,
        <div key="detail" aria-live="polite">
          <Detail part={part} api={api} />
        </div>,
      ]}
      footer={{ status: `${PARTS.length} parts in ${LAYERS.length} layers · version 0.2.0` }}
    />
  );
}
