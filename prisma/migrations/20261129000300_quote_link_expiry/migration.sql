-- When a customer's quote link stops working. Additive: existing quotes stay NULL, which never expires, so no link already sent stops working.
ALTER TABLE "Quote" ADD COLUMN "linkExpiresAt" TIMESTAMP(3);
