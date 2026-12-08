-- Waiting list and deposits not paid yet.
--
-- A booking whose service asks for a deposit is asked for it once when it is
-- made and once more a few days before the visit while it is still unpaid.
-- The two stamps are what make each ask go once (appointments/deposits.ts).
-- No new index: the sweep reads upcoming bookings by ("tenantId", "startsAt"),
-- which is already there.
ALTER TABLE "appointments" ADD COLUMN "depositRequestedAt" TIMESTAMP(3);
ALTER TABLE "appointments" ADD COLUMN "depositReminderSentAt" TIMESTAMP(3);

-- Bookings already ahead were made before patients were asked for deposits:
-- the "when it was booked" ask has passed, so they are not all written to on
-- the day this ships. They still get the ask before the visit.
UPDATE "appointments" SET "depositRequestedAt" = CURRENT_TIMESTAMP
WHERE "startsAt" > CURRENT_TIMESTAMP AND "deletedAt" IS NULL;

-- Imported bookings never message a patient on their own. The import stamps
-- both visit reminders with the same instant, which a booking made here never
-- has (its two reminders go 46 hours apart).
UPDATE "appointments" SET "depositReminderSentAt" = CURRENT_TIMESTAMP
WHERE "startsAt" > CURRENT_TIMESTAMP AND "deletedAt" IS NULL
  AND "reminderSentAt" IS NOT NULL AND "reminderSentAt" = "finalReminderSentAt";

-- AlterEnum: the desk is told when a time opens for someone on the waiting
-- list, and when a deposit is still unpaid close to the visit.
ALTER TYPE "NotificationKind" ADD VALUE 'WAITLIST_SLOT_OPEN';
ALTER TYPE "NotificationKind" ADD VALUE 'DEPOSIT_DUE';
