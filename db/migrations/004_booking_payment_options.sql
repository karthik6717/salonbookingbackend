-- ============================================================
-- Booking payment options: online, cash, pay after service
-- Run after 003_supabase_auth_fast2sms.sql on existing databases.
-- ============================================================

ALTER TABLE bookings
ADD COLUMN IF NOT EXISTS payment_method varchar(24) NOT NULL DEFAULT 'online';

ALTER TABLE bookings
ADD COLUMN IF NOT EXISTS payment_status varchar(24) NOT NULL DEFAULT 'pending';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'bookings_payment_method_check'
      AND table_schema = 'public'
      AND table_name = 'bookings'
  ) THEN
    ALTER TABLE bookings
      ADD CONSTRAINT bookings_payment_method_check
      CHECK (payment_method IN ('online','cash','pay_after_service'));
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'bookings_payment_status_check'
      AND table_schema = 'public'
      AND table_name = 'bookings'
  ) THEN
    ALTER TABLE bookings
      ADD CONSTRAINT bookings_payment_status_check
      CHECK (payment_status IN ('pending','paid','not_required','refunded'));
  END IF;
END $$;

UPDATE bookings
SET payment_status = 'not_required'
WHERE amount_paise = 0
  AND payment_status = 'pending';
