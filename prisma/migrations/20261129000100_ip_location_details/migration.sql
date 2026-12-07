-- Finer IP-location detail (postal code, estimated coordinates, accuracy radius, lookup outcome) stored beside the approximate location that is
-- already recorded. Additive only: every column is nullable, no existing row is changed, nothing is backfilled and nothing is removed.
-- The last sign-in columns are overwritten by the next sign-in and removed with the account, like the rest of that block.

ALTER TABLE "Account"
  ADD COLUMN "lastSignInPostalCode" TEXT,
  ADD COLUMN "lastSignInLatitude" DOUBLE PRECISION,
  ADD COLUMN "lastSignInLongitude" DOUBLE PRECISION,
  ADD COLUMN "lastSignInAccuracyKm" INTEGER,
  ADD COLUMN "lastSignInGeoStatus" TEXT;

ALTER TABLE "LeadSubmissionInfo"
  ADD COLUMN "postalCode" TEXT,
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "accuracyRadiusKm" INTEGER,
  ADD COLUMN "geoStatus" TEXT;

ALTER TABLE "InquirySubmissionInfo"
  ADD COLUMN "postalCode" TEXT,
  ADD COLUMN "latitude" DOUBLE PRECISION,
  ADD COLUMN "longitude" DOUBLE PRECISION,
  ADD COLUMN "accuracyRadiusKm" INTEGER,
  ADD COLUMN "geoStatus" TEXT;

ALTER TABLE "IpCapture"
  ADD COLUMN "geoPostalCode" TEXT,
  ADD COLUMN "geoLatitude" DOUBLE PRECISION,
  ADD COLUMN "geoLongitude" DOUBLE PRECISION,
  ADD COLUMN "geoAccuracyKm" INTEGER,
  ADD COLUMN "geoStatus" TEXT;
