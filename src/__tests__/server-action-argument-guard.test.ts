// @vitest-environment node
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

// Every export of a "use server" file is a network endpoint whose argument TYPES are not enforced at run time. A database filter ({ not: "" }) sent where an id
// belongs turned "this record" into "every record" (2026-11-28; see src/server/action-args.ts). This guard reads every action and requires each argument that is
// declared as text, or as an object, to be checked inside the action before it is used. A new action that forgets fails here.

const SRC = path.resolve(__dirname, "..");

type Param = { name: string; type: string };
type Action = { file: string; name: string; params: Param[]; body: string };

function serverActionFiles(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!["__tests__", "__integration__", "generated", "node_modules"].includes(entry.name)) serverActionFiles(full, out);
    } else if (/\.tsx?$/.test(entry.name) && /^\s*(?:\/\/[^\n]*\n|\/\*[\s\S]*?\*\/\s*)*["']use server["']/.test(fs.readFileSync(full, "utf8"))) out.push(full);
  }
  return out;
}

function actions(): Action[] {
  const found: Action[] = [];
  for (const file of serverActionFiles(SRC)) {
    const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
    for (const node of source.statements) {
      if (!ts.isFunctionDeclaration(node) || !node.name || !node.body) continue;
      if (!node.modifiers?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword)) continue;
      found.push({
        file: path.relative(path.join(SRC, "server"), file).replace(/\\/g, "/"),
        name: node.name.text,
        params: node.parameters.map((p) => ({ name: p.name.getText(), type: p.type?.getText() ?? "(none)" })),
        body: node.body.getText(),
      });
    }
  }
  return found;
}

/** Arguments that cannot carry a query value, or are checked through a helper this text search does not follow. Each entry says why. */
const REVIEWED: Record<string, string> = {
  "actions/accounts.ts createAccount input": "parsed by createAccountSchema as the first statement",
  "actions/bookings.ts sendAirlineConfirmationEmail options": "recipients / recipientIds are validated against the booking's own address list; resend is not queried",
  "actions/bulk-contacts.ts previewBulkContacts rows": "every row goes through rowSchema.parse",
  "actions/bulk-contacts.ts bulkCreateContacts rows": "every row goes through rowSchema.parse",
  "actions/bulk-selection.ts bulkEnrollInSequence input": "kind and ids go through parseSelection (zod); sequenceId is typeof-checked",
  "actions/bulk-selection.ts bulkDeleteRecords input": "kind and ids go through parseSelection (zod)",
  "actions/campaign-delivery.ts previewCampaignDesign design": "validateDesign; never reaches a query",
  "actions/cancellation.ts confirmCancellationByCustomer passengers": "each passenger is parsed by cancellationPassengerUpdateSchema and must belong to the booking",
  "actions/company.ts uploadCompanyLogo formData": "a FormData file; type, size and content are validated",
  "actions/contact-inquiries.ts markInquiryRead source": "assertInquiryAccess parses it as an enum before any query",
  "actions/contact-inquiries.ts updateInquiryStatus source": "assertInquiryAccess parses it as an enum before any query",
  "actions/contact-inquiries.ts assignInquiry source": "assertInquiryAccess parses it as an enum before any query",
  "actions/contact-inquiries.ts addInquiryNote source": "assertInquiryAccess parses it as an enum before any query",
  "actions/contact-inquiries.ts deleteInquiry source": "assertInquiryAccess parses it as an enum before any query",
  "actions/contacts.ts updateContactField patch": "each of the three name fields is type-checked; nothing else is written",
  "actions/database-backup.ts deleteDatabaseBackup id": "isValidBackupId accepts only the generated file-name form",
  "actions/quotes.ts updateQuoteInternalNotes patch": "only two scalar columns of the already-authorised quote are written",
  "actions/sequences.ts moveStep direction": "compared with the two allowed values first",
  "actions/sequences.ts resolveUncertainDelivery decision": "compared with the two allowed values first",
  "queries/reference-data.ts listLeadEligibleAgents companyId": "staffListScope requires it to be the caller's own company id (typeof checked)",
  "queries/reference-data.ts listTaskEligibleAgents companyId": "staffListScope requires it to be the caller's own company id (typeof checked)",
  "actions/gmail-connect.ts startGmailConnect returnTo": "safeGmailReturnPath validates it; it only sets a cookie",
  "actions/google-auth.ts signInWithGoogle idToken": "verified as a Google ID token before any account lookup",
  "actions/leads.ts createLead input": "parsed by createLeadSchema as the first statement",
  "actions/sequence-enroll-contacts.ts previewEnrollAllContacts input": "sequenceId is typeof-checked in authorize()",
  "actions/sequence-enroll-contacts.ts enrollContactsBatch input": "sequenceId is typeof-checked in authorize(); cursor and recipientMode are checked inline",
  "actions/sequence-status-enroll.ts previewEnrollByStatus input": "sequenceId is typeof-checked in authorize(); statuses go through parseStatuses",
  "actions/sequence-status-enroll.ts enrollLeadsByStatus input": "sequenceId is typeof-checked in authorize(); statuses go through parseStatuses",
  "actions/sequence-step-content.ts analyzeSequenceStepDraft input": "parseDraft checks every field; no query",
  "actions/sequence-step-content.ts previewSequenceStepEmail input": "parseDraft checks every field; no query",
  "actions/sequences.ts enrollLeads options": "only recipientMode is read, through isRecipientMode",
  "actions/sequences.ts enrollContacts options": "only recipientMode is read, through isRecipientMode",
  "actions/sequences.ts startSequenceForLead recipientIds": "resolved by resolveSendRecipients against the lead's own customer",
  "actions/sequences.ts startSequenceForLead recipientEmail": "resolved by resolveSendRecipients against the lead's own customer",
  "queries/reference-data.ts listLeadEligibleAgents opts": "company is checked by staffListScope; includeIds only widens the caller's own company list",
  "queries/reference-data.ts listTaskEligibleAgents opts": "company is checked by staffListScope; includeIds only widens the caller's own company list",
};

const NOT_QUERY_VALUES = /^(boolean|number|unknown)(\s*\|\s*(undefined|null))*$/;

function isChecked(action: Action, name: string): boolean {
  const n = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return [
    new RegExp(`(require|optional)(Id|IdList|Text|TextList)Args\\([^;]*\\b${n}\\b`),
    new RegExp(`typeof\\s+${n}\\b`),
    new RegExp(`\\.(safeParse|parse)\\(\\s*${n}\\b`),
    new RegExp(`Array\\.isArray\\(\\s*${n}\\b`),
  ].some((re) => re.test(action.body));
}

describe("Server Action arguments are checked at run time", () => {
  const all = actions();

  it("finds the actions (a broken search must not pass silently)", () => {
    expect(all.length).toBeGreaterThan(150);
  });

  it("every text or object argument is checked inside its action", () => {
    const unchecked = all.flatMap((a) =>
      a.params.filter((p) => !NOT_QUERY_VALUES.test(p.type) && !REVIEWED[`${a.file} ${a.name} ${p.name}`] && !isChecked(a, p.name)).map((p) => `${a.file} ${a.name}(${p.name}: ${p.type})`),
    );
    expect(unchecked).toEqual([]);
  });

  it("the reviewed list has no stale entries", () => {
    const known = new Set(all.flatMap((a) => a.params.map((p) => `${a.file} ${a.name} ${p.name}`)));
    expect(Object.keys(REVIEWED).filter((key) => !known.has(key))).toEqual([]);
  });
});

// The checks above read exported function declarations. An action written any other way would be a network endpoint they never see, so no other form is allowed.
describe("every Server Action is written in the one form the argument check reads", () => {
  const sources = (dir: string, out: string[] = []): string[] => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!["__tests__", "__integration__", "generated", "node_modules"].includes(entry.name)) sources(full, out);
      } else if (/\.(tsx?|jsx?|mjs)$/.test(entry.name) && !/\.test\./.test(entry.name)) out.push(full);
    }
    return out;
  };
  const isDirective = (s: ts.Statement) => ts.isExpressionStatement(s) && ts.isStringLiteral(s.expression) && s.expression.text === "use server";

  it("a \"use server\" file exports only function declarations, and no function declares itself a Server Action inline", () => {
    const problems: string[] = [];
    for (const file of sources(SRC)) {
      const text = fs.readFileSync(file, "utf8");
      if (!/["']use server["']/.test(text)) continue;
      const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
      const where = path.relative(SRC, file).replace(/\\/g, "/");
      if (source.statements.length > 0 && isDirective(source.statements[0])) {
        for (const node of source.statements) {
          const exported = ts.canHaveModifiers(node) && ts.getModifiers(node)?.some((m) => m.kind === ts.SyntaxKind.ExportKeyword);
          if (ts.isExportAssignment(node)) problems.push(`${where}: export default expression`);
          else if (ts.isExportDeclaration(node) && !node.isTypeOnly) problems.push(`${where}: export list or re-export`);
          else if (exported && !ts.isTypeAliasDeclaration(node) && !ts.isInterfaceDeclaration(node) && !ts.isFunctionDeclaration(node)) problems.push(`${where}: exported ${ts.SyntaxKind[node.kind]}`);
          else if (exported && ts.isFunctionDeclaration(node) && !node.name) problems.push(`${where}: unnamed exported function`);
        }
      }
      const visit = (node: ts.Node) => {
        if (ts.isFunctionLike(node) && "body" in node && node.body && ts.isBlock(node.body as ts.Node)) {
          const first = (node.body as ts.Block).statements[0];
          if (first && isDirective(first)) problems.push(`${where}: inline "use server"`);
        }
        ts.forEachChild(node, visit);
      };
      visit(source);
    }
    expect(problems).toEqual([]);
  });
});
