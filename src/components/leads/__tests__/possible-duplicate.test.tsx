// @vitest-environment jsdom
import { describe, it, expect, afterEach } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

afterEach(cleanup);
import { PossibleDuplicateBanner } from "../possible-duplicate-banner";
import { DuplicateMark } from "../duplicate-mark";

const who = (id: string, first: string) => ({ id, createdAt: new Date("2026-12-24T10:05:00Z"), contact: { firstName: first, lastName: "Doe" } });

describe("PossibleDuplicateBanner", () => {
  it("shows nothing for an ordinary lead", () => {
    const { container } = render(<PossibleDuplicateBanner original={null} originalNotVisible={false} repeats={[]} />);
    expect(container.firstChild).toBeNull();
  });

  it("on a marked lead: says so plainly and links to the original it may open", () => {
    render(<PossibleDuplicateBanner original={who("lead-orig", "Jane")} originalNotVisible={false} repeats={[]} />);
    expect(screen.getByText("Possible duplicate.")).toBeTruthy();
    const link = screen.getByRole("link", { name: /Jane Doe, received/ });
    expect(link.getAttribute("href")).toBe("/leads/lead-orig");
    expect(screen.getByRole("note").textContent).toMatch(/not handed out separately/);
  });

  it("a viewer who may not open the original sees that it exists but never its name or a link", () => {
    render(<PossibleDuplicateBanner original={null} originalNotVisible={true} repeats={[]} />);
    expect(screen.getByText("Possible duplicate.")).toBeTruthy();
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByRole("note").textContent).toMatch(/belongs to someone else/);
  });

  it("on an original: lists the possible duplicates received for it, each as a link to its own lead, and says none changed it", () => {
    render(<PossibleDuplicateBanner original={null} originalNotVisible={false} repeats={[who("d1", "Jane"), who("d2", "Jane")]} />);
    expect(screen.getByRole("note").textContent).toMatch(/2 possible duplicates were received for this lead/);
    expect(screen.getAllByRole("link").map((a) => a.getAttribute("href"))).toEqual(["/leads/d1", "/leads/d2"]);
    expect(screen.getByRole("note").textContent).toMatch(/none changed this one/);
  });
});

describe("DuplicateMark (the Leads list)", () => {
  it("is absent for an ordinary lead", () => {
    const { container } = render(<DuplicateMark originalId={null} openable={new Set()} />);
    expect(container.firstChild).toBeNull();
  });
  it("is a link to the original when the viewer may open it, plain text when not", () => {
    const { rerender } = render(<DuplicateMark originalId="o1" openable={new Set(["o1"])} />);
    expect(screen.getByRole("link", { name: "Possible duplicate: open the original lead" }).getAttribute("href")).toBe("/leads/o1");
    rerender(<DuplicateMark originalId="o1" openable={new Set()} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByTestId("possible-duplicate-mark").textContent).toBe("Possible duplicate");
  });
});
