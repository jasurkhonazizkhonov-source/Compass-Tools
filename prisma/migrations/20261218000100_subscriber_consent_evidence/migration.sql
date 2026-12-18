-- How each subscriber came to be on the list, and who recorded it. Additive and backward compatible: nothing is removed, no existing row changes status, and no existing
-- subscriber is unsubscribed or suppressed by this migration. The record is EVIDENCE of how the address arrived; it does not by itself establish consent in law.
--
--   CUSTOMER_OPT_IN    the person signed up themselves (the public sign-up).
--   STAFF_ATTESTED     a staff member recorded that the person agreed to marketing e-mail, naming themselves and the wording they confirmed (consentRecordedById, consentWording).
--   STAFF_ENTERED      a staff member entered the address and did NOT record that the person agreed. Never sent marketing e-mail.
--   LEGACY_UNVERIFIED  older record whose origin is not recorded. Sent marketing e-mail as before, unless MARKETING_EXCLUDE_UNVERIFIED_SUBSCRIBERS is set.
CREATE TYPE "SubscriberConsentBasis" AS ENUM ('CUSTOMER_OPT_IN', 'STAFF_ATTESTED', 'STAFF_ENTERED', 'LEGACY_UNVERIFIED');

ALTER TABLE "Subscriber"
  ADD COLUMN "consentBasis" "SubscriberConsentBasis" NOT NULL DEFAULT 'LEGACY_UNVERIFIED',
  ADD COLUMN "consentRecordedAt" TIMESTAMP(3),
  ADD COLUMN "consentRecordedById" TEXT,
  ADD COLUMN "consentWording" VARCHAR(500);

-- Classify what is already there by how it was added (the `source` column the code has always written). Nothing is guessed beyond that:
UPDATE "Subscriber" SET "consentBasis" = 'STAFF_ENTERED'     WHERE "source" IN ('crm_new_lead', 'crm_bulk_contacts');   -- added by a pre-ticked staff box: no agreement recorded
UPDATE "Subscriber" SET "consentBasis" = 'LEGACY_UNVERIFIED' WHERE "source" IS NULL OR "source" = 'bulk_import' OR "source" LIKE 'sequence%';
UPDATE "Subscriber" SET "consentBasis" = 'CUSTOMER_OPT_IN', "consentRecordedAt" = "subscribedAt"
  WHERE "source" IS NOT NULL AND "source" NOT IN ('crm_new_lead', 'crm_bulk_contacts', 'bulk_import') AND "source" NOT LIKE 'sequence%'; -- the public sign-up form's own submissions

-- A row created by any code path that does not state a basis is NOT sendable by default: a future path has to say how the address arrived.
ALTER TABLE "Subscriber" ALTER COLUMN "consentBasis" SET DEFAULT 'STAFF_ENTERED';

CREATE INDEX "Subscriber_companyId_status_consentBasis_idx" ON "Subscriber"("companyId", "status", "consentBasis");
