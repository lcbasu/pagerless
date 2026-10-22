import { lcdText } from "../lib/format";

type LcdProps = {
  lines: string[];
  size?: "sm" | "md";
  /** Announce changes to screen readers (e.g. "MAYAS-SHOP IS ONLINE"). */
  live?: boolean;
  className?: string;
};

/** The LCD panel: VT323 on pager green, upper case, with a blinking cursor after the last line. */
export function Lcd({ lines, size = "md", live, className }: LcdProps) {
  const text = lines.map(lcdText);
  return (
    <div
      className={["lcd", size === "sm" ? "sm" : "", className ?? ""].filter(Boolean).join(" ")}
      aria-live={live ? "polite" : undefined}
      data-testid="lcd"
    >
      {/* Screen readers get one sentence; the visual keeps the pager line breaks and cursor. */}
      <span className="sr-only">{text.join(" ")}</span>
      <span aria-hidden="true">
        {text.join("\n")}
        <span className="cursor">_</span>
      </span>
    </div>
  );
}

/** A pager device around an LCD. */
export function Pager({ brand = "PAGERLESS", lines, hotKey }: { brand?: string; lines: string[]; hotKey?: boolean }) {
  return (
    <div className="pager">
      <div className="brand" aria-hidden="true">
        {brand}
      </div>
      <Lcd lines={lines} />
      <div className="keys" aria-hidden="true">
        <span />
        <span className={hotKey ? "hot" : undefined} />
        <span />
      </div>
    </div>
  );
}
