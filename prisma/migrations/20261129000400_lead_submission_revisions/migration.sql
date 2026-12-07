-- Versions of website flight requests, so a customer's change updates (or is attached to) the same lead. Additive: a new table only.
CREATE TABLE "LeadSubmissionRevision" (
    "id" TEXT NOT NULL,
    "leadId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "bodySha256" TEXT NOT NULL,
    "data" JSONB NOT NULL,
    "outcome" TEXT NOT NULL,
    "createdContact" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LeadSubmissionRevision_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "LeadSubmissionRevision_leadId_revision_key" ON "LeadSubmissionRevision"("leadId", "revision");
ALTER TABLE "LeadSubmissionRevision" ADD CONSTRAINT "LeadSubmissionRevision_leadId_fkey" FOREIGN KEY ("leadId") REFERENCES "Lead"("id") ON DELETE CASCADE ON UPDATE CASCADE;
