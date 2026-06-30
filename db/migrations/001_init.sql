-- ============================================================
-- Salon Booking Backend — Initial schema
-- Run in Supabase SQL editor (or via psql)
-- ============================================================

-- 1. Users (customers + admin)
CREATE TABLE IF NOT EXISTS users (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone       varchar(16) UNIQUE NOT NULL,
  name        varchar(120),
  email       varchar(200),
  role        varchar(20) NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

-- 2. OTP requests (custom MSG91 flow)
CREATE TABLE IF NOT EXISTS otp_requests (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  phone        varchar(16) NOT NULL,
  otp_hash     varchar(120) NOT NULL,
  expires_at   timestamptz NOT NULL,
  attempts     int NOT NULL DEFAULT 0,
  verified     boolean NOT NULL DEFAULT false,
  created_at   timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_otp_phone_created ON otp_requests (phone, created_at DESC);

-- 3. Services
CREATE TABLE IF NOT EXISTS services (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name              varchar(120) NOT NULL,
  description       text,
  duration_minutes  int NOT NULL DEFAULT 30 CHECK (duration_minutes > 0),
  price_paise       int NOT NULL CHECK (price_paise >= 0),
  image_url         text,
  is_active         boolean NOT NULL DEFAULT true,
  created_at        timestamptz NOT NULL DEFAULT now()
);

-- 4. Shop config (singleton)
CREATE TABLE IF NOT EXISTS shop_config (
  id                   int PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  open_time            time NOT NULL DEFAULT '09:00',
  close_time           time NOT NULL DEFAULT '21:00',
  slot_minutes         int NOT NULL DEFAULT 30 CHECK (slot_minutes > 0),
  capacity_per_slot    int NOT NULL DEFAULT 5 CHECK (capacity_per_slot > 0),
  timezone             varchar(64) NOT NULL DEFAULT 'Asia/Kolkata',
  updated_at           timestamptz NOT NULL DEFAULT now()
);
INSERT INTO shop_config (id) VALUES (1) ON CONFLICT (id) DO NOTHING;

-- 5. Bookings
CREATE TABLE IF NOT EXISTS bookings (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  service_id    uuid NOT NULL REFERENCES services(id),
  slot_start    timestamptz NOT NULL,
  slot_end      timestamptz NOT NULL,
  status        varchar(24) NOT NULL DEFAULT 'pending_payment'
                CHECK (status IN ('pending_payment','confirmed','cancelled','completed')),
  payment_method varchar(24) NOT NULL DEFAULT 'online'
                CHECK (payment_method IN ('online','cash','pay_after_service')),
  payment_status varchar(24) NOT NULL DEFAULT 'pending'
                CHECK (payment_status IN ('pending','paid','not_required','refunded')),
  amount_paise  int NOT NULL DEFAULT 0 CHECK (amount_paise >= 0),
  created_at    timestamptz NOT NULL DEFAULT now(),
  cancelled_at  timestamptz,
  cancel_reason text
);
CREATE INDEX IF NOT EXISTS idx_bookings_slot       ON bookings (slot_start);
CREATE INDEX IF NOT EXISTS idx_bookings_user_slot  ON bookings (user_id, slot_start DESC);
CREATE INDEX IF NOT EXISTS idx_bookings_status_slot ON bookings (status, slot_start);

-- 6. Payments
CREATE TABLE IF NOT EXISTS payments (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id          uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  razorpay_order_id   varchar(64),
  razorpay_payment_id varchar(64),
  amount_paise        int NOT NULL,
  status              varchar(24) NOT NULL DEFAULT 'created'
                      CHECK (status IN ('created','captured','failed','refunded')),
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_payments_booking ON payments (booking_id);
CREATE INDEX IF NOT EXISTS idx_payments_order   ON payments (razorpay_order_id);

-- 7. Ratings
CREATE TABLE IF NOT EXISTS ratings (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid UNIQUE NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id),
  service_id  uuid NOT NULL REFERENCES services(id),
  stars       int NOT NULL CHECK (stars BETWEEN 1 AND 5),
  comment     text,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_ratings_service ON ratings (service_id);

-- 8. Blocked slots (holidays / owner-blocked windows)
CREATE TABLE IF NOT EXISTS blocked_slots (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_start  timestamptz UNIQUE NOT NULL,
  reason      text,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- 9. Notification log
CREATE TABLE IF NOT EXISTS notification_log (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  booking_id  uuid NOT NULL REFERENCES bookings(id) ON DELETE CASCADE,
  type        varchar(32) NOT NULL CHECK (type IN ('confirmation','reminder','cancellation')),
  sent_at     timestamptz NOT NULL DEFAULT now(),
  status      varchar(16) NOT NULL DEFAULT 'sent' CHECK (status IN ('sent','failed')),
  detail      text
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_notif_booking_type ON notification_log (booking_id, type);

-- ============================================================
-- RPC: book_slot — atomic capacity check + insert
-- Prevents over-booking under concurrent requests.
-- ============================================================
CREATE OR REPLACE FUNCTION book_slot(
  p_user_id     uuid,
  p_service_id  uuid,
  p_slot_start  timestamptz
) RETURNS json LANGUAGE plpgsql AS $$
DECLARE
  v_capacity   int;
  v_count      int;
  v_duration   int;
  v_price      int;
  v_slot_end   timestamptz;
  v_booking    bookings%ROWTYPE;
BEGIN
  -- Lock shop_config row so capacity reads are stable for this txn
  SELECT capacity_per_slot INTO v_capacity FROM shop_config WHERE id = 1 FOR SHARE;

--check blocked slot
  IF EXISTS (SELECT 1 FROM blocked_slots WHERE slot_start = p_slot_start) THEN
    RAISE EXCEPTION 'Slot_blocked';
  END IF;

  -- Get service duration and price
  SELECT duration_minutes, price_paise INTO v_duration, v_price FROM services WHERE id = p_service_id AND is_active = true;
  IF v_duration IS NULL THEN
    RAISE EXCEPTION 'Service_not_found';
  END IF;

  v_slot_end := p_slot_start + (v_duration || ' minutes')::interval;

  -- Serialize concurrent booking attempts for the same slot, including the zero-bookings case.
  PERFORM pg_advisory_xact_lock(hashtextextended(p_slot_start::text, 0));

  SELECT COUNT(*) INTO v_count FROM bookings
  WHERE slot_start = p_slot_start AND status IN ('pending_payment','confirmed');

  IF v_count >= v_capacity THEN
    RAISE EXCEPTION 'Slot_full';
  END IF;

  INSERT INTO bookings (user_id, service_id, slot_start, slot_end, status, amount_paise)
  VALUES (p_user_id, p_service_id, p_slot_start, v_slot_end, 'pending_payment', v_price)
  RETURNING * INTO v_booking;

  RETURN row_to_json(v_booking);
END; $$;
