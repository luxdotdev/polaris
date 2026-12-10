"use client";

/** A segmented control (Paper T3): a radio group whose chosen option is a soft fill. */
export function Segmented<T extends string | number>({
  label,
  value,
  options,
  onChange,
  size = "sm",
}: {
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly onChange: (value: T) => void;
  readonly size?: "sm" | "md";
}) {
  const pad = size === "md" ? "px-3 py-1.5" : "px-2.5 py-[5px]";

  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex gap-0.5 rounded-[8px] border border-[#BCD3FF26] p-[3px]"
    >
      {options.map((option) => {
        const checked = option.value === value;

        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={checked}
            onClick={() => onChange(option.value)}
            className={`${pad} rounded-[6px] text-[13px] leading-4 whitespace-nowrap transition-colors ${
              checked ? "text-text-strong bg-[#BCD3FF1F]" : "text-site-muted hover:text-text-strong"
            }`}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}
