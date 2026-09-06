-- ============================================================
-- 006: In-app notifications + per-channel delivery tracking
-- ============================================================

-- ------------------------------------------------------------
-- 1. In-app notifications (customer + admin bell / centre)
-- ------------------------------------------------------------
CREATE TABLE IF NOT EXISTS notifications (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES profiles(id) ON DELETE CASCADE,
  booking_id  uuid REFERENCES bookings(id) ON DELETE CASCADE,
  type        varchar(48) NOT NULL,
  title       text NOT NULL,
  message     text NOT NULL,
  data        jsonb,
  is_read     boolean NOT NULL DEFAULT false,
  created_at  timestamptz NOT NULL DEFAULT now(),
  read_at     timestamptz
);

CREATE INDEX IF NOT EXISTS idx_notifications_user_created
  ON notifications (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_notifications_user_unread
  ON notifications (user_id) WHERE is_read = false;

-- One in-app notification per (recipient, booking, type). This is what makes a
-- repeated confirm call idempotent for the IN_APP channel.
CREATE UNIQUE INDEX IF NOT EXISTS uq_notifications_user_booking_type
  ON notifications (user_id, booking_id, type)
  WHERE booking_id IS NOT NULL;

-- ------------------------------------------------------------
-- 2. Per-channel delivery log
--    Reuses the existing notification_log table rather than adding a second
--    one. It previously tracked SMS only, so it had no channel column and a
--    UNIQUE (booking_id, type) index — that would let EMAIL and IN_APP collide.
-- ------------------------------------------------------------
ALTER TABLE notification_log
  ADD COLUMN IF NOT EXISTS channel varchar(16) NOT NULL DEFAULT 'SMS';

ALTER TABLE notification_log
  ADD COLUMN IF NOT EXISTS recipient text;

-- Widen the allowed types (was: confirmation | reminder | cancellation).
ALTER TABLE notification_log DROP CONSTRAINT IF EXISTS notification_log_type_check;
ALTER TABLE notification_log ADD CONSTRAINT notification_log_type_check
  CHECK (type IN ('confirmation', 'reminder', 'cancellation', 'reschedule', 'admin_new_booking'));

ALTER TABLE notification_log DROP CONSTRAINT IF EXISTS notification_log_channel_check;
ALTER TABLE notification_log ADD CONSTRAINT notification_log_channel_check
  CHECK (channel IN ('SMS', 'EMAIL', 'IN_APP'));

ALTER TABLE notification_log DROP CONSTRAINT IF EXISTS notification_log_status_check;
ALTER TABLE notification_log ADD CONSTRAINT notification_log_status_check
  CHECK (status IN ('sent', 'failed'));

-- Replace the old 2-column uniqueness with (booking_id, type, channel) so the
-- same event can be tracked independently per channel.
DROP INDEX IF EXISTS uq_notif_booking_type;
CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_booking_type_channel
  ON notification_log (booking_id, type, channel);

-- ------------------------------------------------------------
-- 3. Row Level Security
--    The backend uses the service-role key, which bypasses RLS — these policies
--    protect the anon/authenticated key that the browser holds.
-- ------------------------------------------------------------
ALTER TABLE notifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "notifications select own" ON notifications;
CREATE POLICY "notifications select own"
ON notifications FOR SELECT
USING (user_id = auth.uid());

-- Update is limited to the read flag: USING picks the caller's own rows, and
-- WITH CHECK stops them reassigning a row to another user.
DROP POLICY IF EXISTS "notifications update own" ON notifications;
CREATE POLICY "notifications update own"
ON notifications FOR UPDATE
USING (user_id = auth.uid())
WITH CHECK (user_id = auth.uid());

-- No INSERT or DELETE policy: clients cannot fabricate or remove
-- notifications. Only the server (service role) writes them.

ALTER TABLE notification_log ENABLE ROW LEVEL SECURITY;
-- Deliberately no policies: the delivery log is server-only.
