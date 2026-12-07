import { describe, it, expect } from "vitest";
import { resolveLeadOrigin, originHeading } from "../lead-origin";

const creation = (over: Partial<{ actorId: string | null; actorName: string | null; description: string }> = {}) => ({ actorId: null, actorName: null, description: "Lead created", ...over });

describe("resolveLeadOrigin: how a lead came to exist, from its own history", () => {
  it("a creation activity with a person is a hand-entered lead, named after that person", () => {
    expect(resolveLeadOrigin({ creation: creation({ actorId: "a1", actorName: "Dana Agent" }), hasWebsiteRecord: false })).toEqual({ kind: "manual", creatorName: "Dana Agent" });
  });

  it("the person wins over any website record (an agent can type in a lead for someone who also used the website)", () => {
    expect(resolveLeadOrigin({ creation: creation({ actorId: "a1", actorName: "Dana Agent" }), hasWebsiteRecord: true }).kind).toBe("manual");
  });

  it("no person but a record only the website produces is a website lead", () => {
    expect(resolveLeadOrigin({ creation: creation(), hasWebsiteRecord: true })).toEqual({ kind: "website" });
  });

  it("no person and the website's own creation text is a website lead (older data without a submission row)", () => {
    expect(resolveLeadOrigin({ creation: creation({ description: "Lead created from website" }), hasWebsiteRecord: false })).toEqual({ kind: "website" });
  });

  it("a person whose name is gone is still a manual lead and no name is invented", () => {
    expect(resolveLeadOrigin({ creation: creation({ actorId: "a1", actorName: null }), hasWebsiteRecord: false })).toEqual({ kind: "manual", creatorName: null });
    expect(resolveLeadOrigin({ creation: creation({ actorId: "a1", actorName: "  " }), hasWebsiteRecord: false })).toEqual({ kind: "manual", creatorName: null });
  });

  it("nothing recorded is 'other': never a guess", () => {
    expect(resolveLeadOrigin({ creation: null, hasWebsiteRecord: false })).toEqual({ kind: "other" });
    expect(resolveLeadOrigin({ creation: creation(), hasWebsiteRecord: false })).toEqual({ kind: "other" });
  });

  it("headings", () => {
    expect(originHeading({ kind: "manual", creatorName: "x" }, "Website")).toBe("Lead Created Manually");
    expect(originHeading({ kind: "website" }, "Website")).toBe("Lead Captured from Website");
    expect(originHeading({ kind: "other" }, "Referral")).toBe("Lead Created — Referral");
  });
});
