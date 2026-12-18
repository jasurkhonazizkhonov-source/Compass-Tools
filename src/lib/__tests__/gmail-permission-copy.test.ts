import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import path from "node:path";
import { GMAIL_CONNECT_SCOPES, GMAIL_METADATA_SCOPE, GMAIL_SEND_SCOPE } from "@/server/auth/gmail-oauth-config";
import { GMAIL_PERMISSION_LINES } from "../gmail-permission-copy";

// What "Connect Gmail" asks Google for, what the connect screen tells staff, and what the privacy policy tells everyone must be the same thing. Google's verification also
// checks the policy against the scopes the app really requests, so a drift between them is a defect, not a wording nit.
const SRC = path.resolve(__dirname, "..", "..");
const privacy = readFileSync(path.join(SRC, "app", "(marketing)", "privacy", "page.tsx"), "utf8").replace(/\s+/g, " ");

describe("Gmail permissions: code, connect screen and privacy policy agree", () => {
  it("the connection requests only send, optional message metadata, and the identity scopes - nothing broader", () => {
    expect([...GMAIL_CONNECT_SCOPES].sort()).toEqual([GMAIL_METADATA_SCOPE, GMAIL_SEND_SCOPE, "email", "openid"].sort());
    for (const broad of ["gmail.readonly", "gmail.modify", "gmail.compose", "gmail.insert", "mail.google.com", "gmail.settings"]) {
      expect(GMAIL_CONNECT_SCOPES.join(" ")).not.toContain(broad);
    }
  });

  it("the connect screen lists exactly the Gmail scopes the connection requests, and marks only reply detection optional", () => {
    expect(GMAIL_PERMISSION_LINES.map((l) => l.scope).sort()).toEqual(GMAIL_CONNECT_SCOPES.filter((s) => s.includes("gmail")).sort());
    expect(GMAIL_PERMISSION_LINES.filter((l) => l.optional).map((l) => l.scope)).toEqual([GMAIL_METADATA_SCOPE]);
  });

  it("the privacy policy names every permission in the same words, says what is and is not read, and carries Google's Limited Use statement", () => {
    for (const line of GMAIL_PERMISSION_LINES) expect(privacy, line.title).toContain(line.title);
    expect(privacy).toContain("does not read the content of any message or attachment");
    expect(privacy).toContain("No Gmail data is sold, used for advertising");
    expect(privacy).toContain("Google API Services User Data Policy");
    expect(privacy).toContain("including the Limited Use requirements");
    expect(privacy).not.toContain("limited to sending mail"); // the old sentence described only the send permission
  });
});
