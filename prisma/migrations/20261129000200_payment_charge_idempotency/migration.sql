-- One recorded charge per request: a nullable, unique request id on PaymentCharge. Additive only; existing rows keep NULL and are not changed.
ALTER TABLE "PaymentCharge" ADD COLUMN "idempotencyKey" TEXT;

CREATE UNIQUE INDEX "PaymentCharge_idempotencyKey_key" ON "PaymentCharge"("idempotencyKey");
