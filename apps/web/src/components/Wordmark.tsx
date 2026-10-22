/**
 * The brand: lowercase "pagerless" in the LCD face. One component everywhere.
 * `topbar` sits on paper; `engraved` is cut into the pager's dark bezel (recessed, low contrast, no glow).
 */
export function Wordmark({ variant = "topbar" }: { variant?: "topbar" | "engraved" }) {
  return <span className={`wordmark ${variant}`}>pagerless</span>;
}
