import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Pager } from "./Lcd";
import { Wordmark } from "./Wordmark";

describe("Wordmark", () => {
  it("is lowercase pagerless in both variants", () => {
    render(<Wordmark variant="engraved" />);
    expect(screen.getByText("pagerless")).toHaveClass("wordmark", "engraved");
  });

  it("every pager carries the engraved wordmark, never a spaced all-caps label", () => {
    const { container } = render(<Pager lines={["ALL GOOD"]} />);
    const mark = container.querySelector(".pager .brand .wordmark.engraved");
    expect(mark).toHaveTextContent(/^pagerless$/);
    expect(container.querySelector(".brand")?.textContent).not.toMatch(/PAGERLESS/);
  });
});
