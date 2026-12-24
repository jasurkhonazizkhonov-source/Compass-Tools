-- Possible-duplicate detection for website flight requests. Additive only: two nullable columns, a self-reference and two indexes. No existing row changes and nothing is
-- backfilled (an older lead has no fingerprint, so it is never matched; guessing one from stored values would not reproduce what the request actually said).
--
--   coreRequestHash        "v1:" + HMAC-SHA-256 (hex) of the request's core identity. Written only while LEAD_IDENTITY_KEY is set.
--   possibleDuplicateOfId  the original lead this one repeats (created less than 30 minutes earlier, same core identity). ON DELETE SET NULL.
ALTER TABLE "Lead" ADD COLUMN "coreRequestHash" TEXT;
ALTER TABLE "Lead" ADD COLUMN "possibleDuplicateOfId" TEXT;

ALTER TABLE "Lead" ADD CONSTRAINT "Lead_possibleDuplicateOfId_fkey" FOREIGN KEY ("possibleDuplicateOfId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE INDEX "Lead_coreRequestHash_createdAt_idx" ON "Lead"("coreRequestHash", "createdAt");
CREATE INDEX "Lead_possibleDuplicateOfId_idx" ON "Lead"("possibleDuplicateOfId");
