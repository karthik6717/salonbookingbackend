-- ============================================================
-- SalonXZ auth migration: Supabase Auth + Fast2SMS OTP
-- Run after 001_init.sql and 002_seed.sql.
-- ============================================================

-- App profiles. New rows use auth.users.id as id. Legacy rows copied from users
-- can be reconciled to auth.users ids when the customer next verifies OTP.
CREATE TABLE IF NOT EXISTS profiles (
  id          uuid PRIMARY KEY,
  phone       text UNIQUE NOT NULL,
  name        text,
  role        text NOT NULL DEFAULT 'customer' CHECK (role IN ('customer','admin')),
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);

INSERT INTO profiles (id, phone, name, role, created_at, updated_at)
SELECT id, phone, name, role, created_at, updated_at
FROM users
ON CONFLICT (phone) DO UPDATE SET
  name = COALESCE(EXCLUDED.name, profiles.name),
  role = EXCLUDED.role,
  updated_at = now();

CREATE TABLE IF NOT EXISTS otp_verifications (
  phone        text NOT NULL,
  otp_hash     text NOT NULL,
  expires_at   timestamptz NOT NULL,
  retry_count  int NOT NULL DEFAULT 0,
  created_at   timestamptz NOT NULL DEFAULT now(),
  verified_at  timestamptz
);

CREATE INDEX IF NOT EXISTS idx_otp_verifications_phone_created
  ON otp_verifications (phone, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_otp_verifications_expiry
  ON otp_verifications (expires_at);

-- Move app-domain ownership from legacy users to profiles.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'bookings_user_id_fkey'
      AND table_schema = 'public'
      AND table_name = 'bookings'
  ) THEN
    ALTER TABLE bookings DROP CONSTRAINT bookings_user_id_fkey;
  END IF;

  ALTER TABLE bookings
    ADD CONSTRAINT bookings_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES profiles(id)
    ON UPDATE CASCADE
    ON DELETE CASCADE;
END $$;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM information_schema.table_constraints
    WHERE constraint_name = 'ratings_user_id_fkey'
      AND table_schema = 'public'
      AND table_name = 'ratings'
  ) THEN
    ALTER TABLE ratings DROP CONSTRAINT ratings_user_id_fkey;
  END IF;

  ALTER TABLE ratings
    ADD CONSTRAINT ratings_user_id_fkey
    FOREIGN KEY (user_id) REFERENCES profiles(id)
    ON UPDATE CASCADE
    ON DELETE CASCADE;
END $$;

-- Keep bookings -> services and ratings -> services/booking constraints unchanged.

CREATE OR REPLACE FUNCTION public.touch_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at = now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_touch_updated_at ON profiles;
CREATE TRIGGER trg_profiles_touch_updated_at
BEFORE UPDATE ON profiles
FOR EACH ROW EXECUTE FUNCTION public.touch_updated_at();

CREATE OR REPLACE FUNCTION public.is_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM profiles
    WHERE id = auth.uid()
      AND role = 'admin'
  );
$$;

ALTER TABLE profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE bookings ENABLE ROW LEVEL SECURITY;
ALTER TABLE payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE ratings ENABLE ROW LEVEL SECURITY;
ALTER TABLE blocked_slots ENABLE ROW LEVEL SECURITY;
ALTER TABLE shop_config ENABLE ROW LEVEL SECURITY;
ALTER TABLE services ENABLE ROW LEVEL SECURITY;
ALTER TABLE notification_log ENABLE ROW LEVEL SECURITY;
ALTER TABLE otp_verifications ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS "profiles select own or admin" ON profiles;
CREATE POLICY "profiles select own or admin"
ON profiles FOR SELECT
TO authenticated
USING (id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "profiles update own or admin" ON profiles;
CREATE POLICY "profiles update own or admin"
ON profiles FOR UPDATE
TO authenticated
USING (id = auth.uid() OR public.is_admin())
WITH CHECK (id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "bookings own or admin select" ON bookings;
CREATE POLICY "bookings own or admin select"
ON bookings FOR SELECT
TO authenticated
USING (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "bookings own insert" ON bookings;
CREATE POLICY "bookings own insert"
ON bookings FOR INSERT
TO authenticated
WITH CHECK (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "bookings own or admin update" ON bookings;
CREATE POLICY "bookings own or admin update"
ON bookings FOR UPDATE
TO authenticated
USING (user_id = auth.uid() OR public.is_admin())
WITH CHECK (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "payments own booking or admin select" ON payments;
CREATE POLICY "payments own booking or admin select"
ON payments FOR SELECT
TO authenticated
USING (
  public.is_admin()
  OR EXISTS (
    SELECT 1 FROM bookings
    WHERE bookings.id = payments.booking_id
      AND bookings.user_id = auth.uid()
  )
);

DROP POLICY IF EXISTS "ratings public read" ON ratings;
CREATE POLICY "ratings public read"
ON ratings FOR SELECT
TO anon, authenticated
USING (true);

DROP POLICY IF EXISTS "ratings own insert" ON ratings;
CREATE POLICY "ratings own insert"
ON ratings FOR INSERT
TO authenticated
WITH CHECK (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "ratings own or admin update" ON ratings;
CREATE POLICY "ratings own or admin update"
ON ratings FOR UPDATE
TO authenticated
USING (user_id = auth.uid() OR public.is_admin())
WITH CHECK (user_id = auth.uid() OR public.is_admin());

DROP POLICY IF EXISTS "services public read" ON services;
CREATE POLICY "services public read"
ON services FOR SELECT
TO anon, authenticated
USING (is_active = true OR public.is_admin());

DROP POLICY IF EXISTS "services admin write" ON services;
CREATE POLICY "services admin write"
ON services FOR ALL
TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "shop_config public read" ON shop_config;
CREATE POLICY "shop_config public read"
ON shop_config FOR SELECT
TO anon, authenticated
USING (true);

DROP POLICY IF EXISTS "shop_config admin write" ON shop_config;
CREATE POLICY "shop_config admin write"
ON shop_config FOR UPDATE
TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "blocked_slots public read" ON blocked_slots;
CREATE POLICY "blocked_slots public read"
ON blocked_slots FOR SELECT
TO anon, authenticated
USING (true);

DROP POLICY IF EXISTS "blocked_slots admin write" ON blocked_slots;
CREATE POLICY "blocked_slots admin write"
ON blocked_slots FOR ALL
TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

DROP POLICY IF EXISTS "notification_log admin only" ON notification_log;
CREATE POLICY "notification_log admin only"
ON notification_log FOR ALL
TO authenticated
USING (public.is_admin())
WITH CHECK (public.is_admin());

-- OTP rows are owned by the backend service-role client only.
DROP POLICY IF EXISTS "otp_verifications service role only" ON otp_verifications;

-- Optional cleanup for old OTP rows. Schedule externally or run manually:
-- DELETE FROM otp_verifications WHERE expires_at < now() - interval '1 day';
