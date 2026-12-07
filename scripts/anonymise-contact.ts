// Preview (default) or erasure of ONE contact's personal details. NOT approved for real data: read docs/CONTACT_ANONYMISATION.md first.
//
//   DATABASE_URL=... npm run contacts:anonymise -- --contact=<id>
//       preview only: counts of what would be erased and what is kept. Changes nothing. Prints no personal detail.
//   DATABASE_URL=... CONTACT_ANONYMISATION_ENABLED=approved npm run contacts:anonymise -- --contact=<id> --apply --actor=<administrator account id> --confirm="ERASE <id>"
//       erases. There is no undo; take and check a backup first.
import { prisma } from "../src/lib/prisma";
import { anonymiseContact, planContactAnonymisation } from "../src/server/privacy/anonymise-contact";

function value(name: string): string {
  return process.argv.slice(2).find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3) ?? "";
}

async function main() {
  const known = /^--(contact|actor|confirm)=|^--apply$/;
  const unknown = process.argv.slice(2).filter((arg) => !known.test(arg));
  const contactId = value("contact");
  if (!contactId || unknown.length) {
    console.error("Usage: contacts:anonymise -- --contact=<id> [--apply --actor=<administrator account id> --confirm=\"ERASE <id>\"]");
    process.exitCode = 1;
    return;
  }
  if (!process.argv.includes("--apply")) {
    const plan = await planContactAnonymisation(prisma, contactId);
    console.log(plan ? JSON.stringify(plan, null, 2) : "Contact not found.");
    console.log("Preview only. Nothing was changed.");
    if (!plan) process.exitCode = 1;
    return;
  }
  const result = await anonymiseContact(prisma, { contactId, actorId: value("actor"), confirmation: value("confirm") });
  console.log(JSON.stringify(result, null, 2));
  if (!result.ok) process.exitCode = 2;
}

main()
  .catch((err) => {
    // The class name and a database code only: a message could carry a value from a record.
    console.error(`anonymise-contact failed (${err instanceof Error ? err.name : "error"}${err && typeof err === "object" && "code" in err ? `: ${String((err as { code: unknown }).code)}` : ""})`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
