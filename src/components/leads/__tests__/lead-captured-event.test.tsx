// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/test/rtl-setup";
import { LeadCapturedEvent, formatCapturedAt } from "../lead-captured-event";
import type { LeadOrigin } from "@/lib/lead-origin";

// The Activity section's first entry: how and when the lead was ORIGINALLY created (Lead.createdAt), kept apart from accepted / reassigned / updated times.
// HOW comes from the lead's own history (lib/lead-origin.ts), never from its Source channel.

const CREATED = new Date("2026-10-02T14:00:00Z"); // 7:00 AM Pacific (PDT)
const WEBSITE: LeadOrigin = { kind: "website" };
const manual = (creatorName: string | null): LeadOrigin => ({ kind: "manual", creatorName });

describe("LeadCapturedEvent", () => {
  it("a lead the website created reads 'Lead Captured from Website' with the original timestamp from createdAt", () => {
    render(<LeadCapturedEvent createdAt={CREATED} source="WEBSITE" origin={WEBSITE} />);
    expect(screen.getByText("Lead Captured from Website")).toBeInTheDocument();
    expect(screen.getByText("October 2, 2026, 7:00 AM PDT")).toBeInTheDocument();
    expect(screen.getByText(/Original submission time/)).toBeInTheDocument();
    expect(screen.queryByTestId("lead-created-by")).not.toBeInTheDocument();
  });

  it("a lead an agent typed in says so and names the agent, even when its Source channel is Website (the form presets it)", () => {
    render(<LeadCapturedEvent createdAt={CREATED} source="WEBSITE" origin={manual("Dana Agent")} />);
    expect(screen.getByText("Lead Created Manually")).toBeInTheDocument();
    expect(screen.getByTestId("lead-created-by")).toHaveTextContent("Created by: Dana Agent");
    expect(screen.getByText("Source: Website")).toBeInTheDocument();
    expect(screen.getByText("October 2, 2026, 7:00 AM PDT")).toBeInTheDocument();
    expect(screen.getByText(/Original creation time/)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/Captured from Website|Original submission/);
  });

  it("a hand-entered lead whose creator is not recorded does not invent a name", () => {
    render(<LeadCapturedEvent createdAt={CREATED} source="PHONE" origin={manual(null)} />);
    expect(screen.getByTestId("lead-created-by")).toHaveTextContent("Created by: not recorded");
  });

  it("renders a machine-readable <time> equal to the stored createdAt (never the browser's clock)", () => {
    const { container } = render(<LeadCapturedEvent createdAt={CREATED} source="WEBSITE" origin={WEBSITE} />);
    expect(container.querySelector("time")?.getAttribute("datetime")).toBe("2026-10-02T14:00:00.000Z");
  });

  it("a lead with no creation record says so instead of claiming a website capture or naming anyone", () => {
    render(<LeadCapturedEvent createdAt={CREATED} source="PHONE" origin={{ kind: "other" }} />);
    expect(screen.getByText("Lead Created — Incoming Call")).toBeInTheDocument();
    expect(screen.getByText(/Who created this lead was not recorded/)).toBeInTheDocument();
    expect(screen.queryByText(/from Website/)).not.toBeInTheDocument();
    expect(screen.getByText(/Original creation time/)).toBeInTheDocument();
  });

  it("a website-source lead with no website record and no creator is not called a website capture", () => {
    render(<LeadCapturedEvent createdAt={CREATED} source="WEBSITE" origin={{ kind: "other" }} />);
    expect(screen.getByText("Lead Created — Website")).toBeInTheDocument();
    expect(screen.queryByText("Lead Captured from Website")).not.toBeInTheDocument();
  });

  it("is explicit that it is not the accepted / reassigned / updated time", () => {
    render(<LeadCapturedEvent createdAt={CREATED} source="WEBSITE" origin={WEBSITE} />);
    expect(screen.getByText(/not when it was accepted, reassigned or last updated/)).toBeInTheDocument();
  });

  it("formats in the CRM's working time zone with the zone named, whatever zone the server runs in", () => {
    expect(formatCapturedAt(new Date("2026-01-15T17:30:00Z"))).toBe("January 15, 2026, 9:30 AM PST");
    expect(formatCapturedAt(new Date("2026-07-15T17:30:00Z"))).toBe("July 15, 2026, 10:30 AM PDT");
  });
});
