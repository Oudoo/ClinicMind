-- The clinic's own file number for a patient, kept when records are imported from another system.
ALTER TABLE "patients" ADD COLUMN "fileNumber" TEXT;
CREATE INDEX "patients_tenantId_fileNumber_idx" ON "patients"("tenantId", "fileNumber");
