import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { describe, expect, it, vi } from "vitest";
import { Segmented, type SegmentOption } from "./Segmented";

type M = "alone" | "ask" | "never";
const OPTS: SegmentOption<M>[] = [
  { value: "alone", label: "Just do it" },
  { value: "ask", label: "Ask me" },
  { value: "never", label: "Never" },
];

function Harness({ options = OPTS, initial = "ask" as M, onChange = vi.fn() }) {
  const [v, setV] = useState<M>(initial);
  return (
    <Segmented
      label="Restart"
      options={options}
      value={v}
      onChange={(m) => {
        onChange(m);
        setV(m);
      }}
    />
  );
}

describe("Segmented", () => {
  it("is a radio group with one tab stop on the selected option", () => {
    render(<Harness />);
    const group = screen.getByRole("radiogroup", { name: "Restart" });
    expect(group).toBeInTheDocument();
    const radios = screen.getAllByRole("radio");
    expect(radios.map((r) => r.getAttribute("tabindex"))).toEqual(["-1", "0", "-1"]);
    expect(screen.getByRole("radio", { name: "Ask me" })).toBeChecked();
  });

  it("selects on click", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Just do it" }));
    expect(onChange).toHaveBeenCalledWith("alone");
    expect(screen.getByRole("radio", { name: "Just do it" })).toBeChecked();
  });

  it("does not fire onChange when clicking the selected option", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.click(screen.getByRole("radio", { name: "Ask me" }));
    expect(onChange).not.toHaveBeenCalled();
  });

  it("moves and selects with arrow keys, wrapping, and Home/End", async () => {
    const onChange = vi.fn();
    render(<Harness onChange={onChange} />);
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Ask me" })).toHaveFocus();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Never" })).toHaveFocus();
    expect(screen.getByRole("radio", { name: "Never" })).toBeChecked();
    await userEvent.keyboard("{ArrowRight}");
    expect(screen.getByRole("radio", { name: "Just do it" })).toBeChecked();
    await userEvent.keyboard("{ArrowLeft}");
    expect(screen.getByRole("radio", { name: "Never" })).toBeChecked();
    await userEvent.keyboard("{Home}");
    expect(screen.getByRole("radio", { name: "Just do it" })).toBeChecked();
    await userEvent.keyboard("{End}");
    expect(screen.getByRole("radio", { name: "Never" })).toBeChecked();
    expect(onChange.mock.calls.map((c) => c[0])).toEqual(["never", "alone", "never", "alone", "never"]);
  });

  it("skips disabled options and never selects them", async () => {
    const onChange = vi.fn();
    const locked: SegmentOption<M>[] = [
      { value: "alone", label: "Just do it", disabled: true },
      { value: "ask", label: "Ask me", disabled: true },
      { value: "never", label: "Never" },
    ];
    render(<Harness options={locked} initial="never" onChange={onChange} />);
    await userEvent.tab();
    expect(screen.getByRole("radio", { name: "Never" })).toHaveFocus();
    await userEvent.keyboard("{ArrowLeft}{ArrowRight}{Home}");
    await userEvent.click(screen.getByRole("radio", { name: "Just do it" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("radio", { name: "Never" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Just do it" })).toBeDisabled();
  });

  it("ignores input while busy", async () => {
    const onChange = vi.fn();
    render(<Segmented label="x" options={OPTS} value="ask" onChange={onChange} busy />);
    await userEvent.click(screen.getByRole("radio", { name: "Never" }));
    expect(onChange).not.toHaveBeenCalled();
    expect(screen.getByRole("radiogroup")).toHaveAttribute("aria-busy", "true");
  });
});
