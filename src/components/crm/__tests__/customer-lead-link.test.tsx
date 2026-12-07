// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { render, screen } from "@testing-library/react";
import "@/test/rtl-setup";
import { CustomerLeadLink } from "../customer-lead-link";

describe("CustomerLeadLink", () => {
  it("links the customer's name to its lead", () => {
    render(<CustomerLeadLink name="Ada Lovelace" leadId="lead_1" />);
    expect(screen.getByRole("link", { name: "Ada Lovelace" })).toHaveAttribute("href", "/leads/lead_1");
  });

  it.each([[null], [undefined], [""]])("is plain text, never a dead link, when there is no lead the viewer may open (%s)", (id) => {
    render(<CustomerLeadLink name="Ada Lovelace" leadId={id as string | null | undefined} />);
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText("Ada Lovelace")).toBeInTheDocument();
  });
});
