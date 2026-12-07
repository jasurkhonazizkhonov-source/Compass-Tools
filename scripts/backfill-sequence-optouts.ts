// Writes down, as permanent opt-outs, the unsubscribe requests customers made through SEQUENCE e-mails before those requests were stored as such (they existed only
// on the enrollment, and would be lost if its lead, contact or sequence were deleted).
//
//   npx tsx scripts/backfill-sequence-optouts.ts            DRY RUN (default): prints counts only, writes nothing, prints no addresses
//   npx tsx scripts/backfill-sequence-optouts.ts --apply    records the opt-outs
//
// It only ever turns an address OFF (adds it as unsubscribed, or marks a subscribed one unsubscribed); it never subscribes anybody, never deletes, and can be run
// again safely. It uses DATABASE_URL like the app does - against production it needs the owner's explicit go-ahead.
import { prisma } from "../src/lib/prisma";
import { enrollmentAddresses, preserveSequenceOptOuts } from "../src/server/email-opt-out";
import { doNotEmail } from "../src/server/sequence-recipients";

async function main() {
  const apply = process.argv.includes("--apply");
  const requested = await prisma.sequenceEnrollment.findMany({ where: { stopReason: "CUSTOMER_UNSUBSCRIBED" }, select: { recipientEmail: true, contact: { select: { primaryEmail: true, companyId: true } } } });
  const byCompany = new Map<string, Set<string>>();
  for (const e of requested) {
    const set = byCompany.get(e.contact.companyId) ?? new Set<string>();
    for (const a of enrollmentAddresses(e)) set.add(a);
    byCompany.set(e.contact.companyId, set);
  }
  let addresses = 0;
  let already = 0;
  for (const [companyId, set] of byCompany) {
    addresses += set.size;
    already += (await doNotEmail(companyId, [...set])).size;
  }
  // Stopped enrollments from before the reason was stored cannot be told apart from a staff member's "unenroll": they are counted, never changed.
  const unknown = await prisma.sequenceEnrollment.count({ where: { status: "UNSUBSCRIBED", stopReason: null } });
  const changed = apply ? await prisma.$transaction((tx) => preserveSequenceOptOuts(tx, {}), { timeout: 120_000 }) : 0;

  console.log(apply ? "APPLIED" : "DRY RUN - nothing was written");
  console.log(`customer unsubscribe requests through sequences: ${requested.length}; distinct addresses: ${addresses}; already on the do-not-email list: ${already}`);
  console.log(apply ? `addresses newly recorded as opted out: ${changed}` : `addresses that would be recorded: ${addresses - already}`);
  console.log(`older stopped enrollments with no recorded reason (not changed; review by hand if needed): ${unknown}`);
}

main()
  .catch((error) => {
    console.error(`backfill-sequence-optouts: ${(error as Error).message}`);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
