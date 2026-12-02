-- ============================================================================
-- ChargeSpot V3 — Hardened Supabase / PostgreSQL Production Schema Blueprint
-- ============================================================================
-- Matches the V3 ChargeSpot domain model, business rules, audit logging,
-- database-level reservation concurrency controls, historical snapshot
-- preservation, transactional RPC workflows, and hardened RLS + least-privilege
-- Data API grants.
--
-- Security & Architecture Guarantees:
--   1. Drivers NEVER directly insert/update/delete `reservations`,
--      `charging_sessions`, or `historical_records`. All booking, modification,
--      cancellation, check-in, session completion, and simulated payment
--      settlement run through transactional SECURITY DEFINER RPCs that compute
--      costs, pre-auth amounts, and payment references exclusively server-side.
--   2. Payment gateway & charger IoT hardware remain simulated services:
--      - Payment methods store tokenized metadata only (no PAN, CVV, PIN, or secrets).
--      - Passwords and auth secrets live exclusively in Supabase Auth (`auth.users`).
--      - Never expose `SUPABASE_SERVICE_ROLE_KEY` in client/frontend code.
--   3. Overlapping reservations (including concurrent transactions) are blocked
--      at the database level via PostgreSQL `btree_gist` exclusion constraints.
--   4. 30-minute modification cutoff and [-15 min, +10 min] check-in window are
--      enforced inside transactional RPCs.
--   5. Vehicle ownership, connector compatibility, payment method ownership,
--      reservation ownership, charger availability, valid state transitions, and
--      `is_demo_seed` authorization are enforced server-side.
--   6. Automatic reconciliation marks unattended reservations as `no_show`,
--      releases charger holds, and voids simulated pre-authorizations.
--   7. Immutable `historical_records` audit trail and historical booking/session
--      snapshots are preserved even if stations or chargers are later deleted.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. Extensions
-- ----------------------------------------------------------------------------
CREATE EXTENSION IF NOT EXISTS "pgcrypto";
CREATE EXTENSION IF NOT EXISTS "btree_gist";

-- ----------------------------------------------------------------------------
-- 2. Enum Types (idempotent for SQL Editor or fresh migrations)
-- ----------------------------------------------------------------------------
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'user_role' AND n.nspname = 'public') THEN
    CREATE TYPE public.user_role AS ENUM ('driver', 'admin');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'account_status' AND n.nspname = 'public') THEN
    CREATE TYPE public.account_status AS ENUM ('active', 'suspended');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'connector_type' AND n.nspname = 'public') THEN
    CREATE TYPE public.connector_type AS ENUM ('CCS2', 'Type 2', 'CHAdeMO', 'NACS');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'charging_current_type' AND n.nspname = 'public') THEN
    CREATE TYPE public.charging_current_type AS ENUM ('AC', 'DC');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'charger_status' AND n.nspname = 'public') THEN
    CREATE TYPE public.charger_status AS ENUM ('available', 'reserved', 'occupied', 'out_of_service');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'reservation_status' AND n.nspname = 'public') THEN
    CREATE TYPE public.reservation_status AS ENUM ('reserved', 'active', 'completed', 'cancelled', 'no_show');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'pre_auth_status' AND n.nspname = 'public') THEN
    CREATE TYPE public.pre_auth_status AS ENUM ('authorized', 'voided', 'void_pending_review', 'captured');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'session_status' AND n.nspname = 'public') THEN
    CREATE TYPE public.session_status AS ENUM ('active', 'completed', 'flagged_missing_energy');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'session_payment_status' AND n.nspname = 'public') THEN
    CREATE TYPE public.session_payment_status AS ENUM ('pending', 'paid', 'failed', 'flagged_review');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'historical_entity_type' AND n.nspname = 'public') THEN
    CREATE TYPE public.historical_entity_type AS ENUM ('station', 'charger', 'user', 'flag', 'system');
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'historical_action_type' AND n.nspname = 'public') THEN
    CREATE TYPE public.historical_action_type AS ENUM (
      'create',
      'update',
      'delete',
      'status_change',
      'role_change',
      'account_status_change',
      'flag_reported',
      'flag_resolved',
      'iot_sync_failure'
    );
  END IF;

  IF NOT EXISTS (SELECT 1 FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace WHERE t.typname = 'historical_source_type' AND n.nspname = 'public') THEN
    CREATE TYPE public.historical_source_type AS ENUM (
      'admin_ui',
      'simulated_iot',
      'driver_report',
      'system_reconciliation'
    );
  END IF;
END
$$;

-- ----------------------------------------------------------------------------
-- 3. Core Tables
-- ----------------------------------------------------------------------------

-- 3.1 Profiles (1:1 with Supabase Auth `auth.users`)
CREATE TABLE IF NOT EXISTS public.profiles (
  id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  email text NOT NULL,
  full_name text NOT NULL,
  phone text NOT NULL DEFAULT '',
  role public.user_role NOT NULL DEFAULT 'driver',
  status public.account_status NOT NULL DEFAULT 'active',
  is_demo_seed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT profiles_email_not_blank_chk CHECK (char_length(btrim(email)) >= 3 AND position('@' IN email) > 1),
  CONSTRAINT profiles_full_name_len_chk CHECK (char_length(btrim(full_name)) BETWEEN 1 AND 120),
  CONSTRAINT profiles_phone_len_chk CHECK (char_length(phone) <= 32)
);

CREATE UNIQUE INDEX IF NOT EXISTS profiles_email_lower_uidx
  ON public.profiles (lower(email));

CREATE INDEX IF NOT EXISTS profiles_role_status_idx
  ON public.profiles (role, status);

-- 3.2 Charging Stations (UC16 — creating a station never auto-creates chargers)
CREATE TABLE IF NOT EXISTS public.stations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  address text NOT NULL,
  city text NOT NULL,
  distance_km numeric(7,2) NOT NULL DEFAULT 0,
  map_x numeric(5,2) NOT NULL DEFAULT 50,
  map_y numeric(5,2) NOT NULL DEFAULT 50,
  latitude numeric(9,6) NOT NULL,
  longitude numeric(9,6) NOT NULL,
  price_per_kwh numeric(6,2) NOT NULL DEFAULT 0.40,
  operating_hours text NOT NULL DEFAULT '24/7',
  amenities text[] NOT NULL DEFAULT ARRAY['24/7 Access']::text[],
  is_demo_seed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT stations_name_len_chk CHECK (char_length(btrim(name)) BETWEEN 1 AND 160),
  CONSTRAINT stations_address_len_chk CHECK (char_length(btrim(address)) BETWEEN 1 AND 240),
  CONSTRAINT stations_city_len_chk CHECK (char_length(btrim(city)) BETWEEN 1 AND 120),
  CONSTRAINT stations_distance_nonneg_chk CHECK (distance_km >= 0),
  CONSTRAINT stations_map_x_range_chk CHECK (map_x >= 0 AND map_x <= 100),
  CONSTRAINT stations_map_y_range_chk CHECK (map_y >= 0 AND map_y <= 100),
  CONSTRAINT stations_latitude_range_chk CHECK (latitude >= -90 AND latitude <= 90),
  CONSTRAINT stations_longitude_range_chk CHECK (longitude >= -180 AND longitude <= 180),
  CONSTRAINT stations_price_range_chk CHECK (price_per_kwh > 0 AND price_per_kwh <= 20),
  CONSTRAINT stations_hours_not_blank_chk CHECK (char_length(btrim(operating_hours)) >= 1)
);

CREATE INDEX IF NOT EXISTS stations_city_idx
  ON public.stations (lower(city));

CREATE INDEX IF NOT EXISTS stations_distance_idx
  ON public.stations (distance_km ASC);

-- 3.3 Chargers / Ports (UC17, UC15, UC18)
CREATE TABLE IF NOT EXISTS public.chargers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  port_id text NOT NULL,
  station_id uuid NOT NULL REFERENCES public.stations(id) ON DELETE CASCADE,
  bay_code text NOT NULL,
  connector_type public.connector_type NOT NULL,
  charging_type public.charging_current_type NOT NULL DEFAULT 'DC',
  max_power_kw numeric(6,2) NOT NULL,
  price_per_kwh numeric(6,2) NOT NULL,
  status public.charger_status NOT NULL DEFAULT 'available',
  is_flagged boolean NOT NULL DEFAULT false,
  has_blocking_fault boolean NOT NULL DEFAULT false,
  last_telemetry_at timestamptz NOT NULL DEFAULT now(),
  last_status_changed_at timestamptz NOT NULL DEFAULT now(),
  last_status_source text NOT NULL DEFAULT 'Admin: System Setup',
  iot_online boolean NOT NULL DEFAULT true,
  is_demo_seed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT chargers_port_id_unique UNIQUE (port_id),
  CONSTRAINT chargers_port_id_format_chk CHECK (port_id ~ '^[A-Z0-9_-]{2,24}$'),
  CONSTRAINT chargers_bay_code_len_chk CHECK (char_length(btrim(bay_code)) BETWEEN 1 AND 32),
  CONSTRAINT chargers_power_range_chk CHECK (max_power_kw > 0 AND max_power_kw <= 1000),
  CONSTRAINT chargers_price_range_chk CHECK (price_per_kwh > 0 AND price_per_kwh <= 20),
  CONSTRAINT chargers_status_source_not_blank_chk CHECK (char_length(btrim(last_status_source)) >= 1)
);

CREATE INDEX IF NOT EXISTS chargers_station_id_idx
  ON public.chargers (station_id);

CREATE INDEX IF NOT EXISTS chargers_status_connector_idx
  ON public.chargers (status, connector_type, charging_type);

CREATE INDEX IF NOT EXISTS chargers_flagged_fault_idx
  ON public.chargers (is_flagged, has_blocking_fault)
  WHERE is_flagged = true OR has_blocking_fault = true;

-- 3.4 Driver Vehicles
CREATE TABLE IF NOT EXISTS public.vehicles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  make text NOT NULL,
  model text NOT NULL,
  year integer NOT NULL,
  license_plate text NOT NULL,
  connector_type public.connector_type NOT NULL,
  battery_capacity_kwh numeric(6,2) NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT vehicles_make_len_chk CHECK (char_length(btrim(make)) BETWEEN 1 AND 80),
  CONSTRAINT vehicles_model_len_chk CHECK (char_length(btrim(model)) BETWEEN 1 AND 80),
  CONSTRAINT vehicles_year_range_chk CHECK (year >= 2005 AND year <= 2035),
  CONSTRAINT vehicles_plate_len_chk CHECK (char_length(btrim(license_plate)) BETWEEN 2 AND 16),
  CONSTRAINT vehicles_battery_range_chk CHECK (battery_capacity_kwh > 0 AND battery_capacity_kwh <= 300)
);

CREATE INDEX IF NOT EXISTS vehicles_user_id_idx
  ON public.vehicles (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS vehicles_one_default_per_user_uidx
  ON public.vehicles (user_id)
  WHERE is_default = true;

-- 3.5 Simulated Payment Methods (Tokenized only — NO PAN, CVV, or secrets)
CREATE TABLE IF NOT EXISTS public.payment_methods (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  brand text NOT NULL,
  last4 text NOT NULL,
  exp_month integer NOT NULL,
  exp_year integer NOT NULL,
  cardholder_name text NOT NULL,
  simulated_token text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT payment_methods_token_unique UNIQUE (simulated_token),
  CONSTRAINT payment_methods_brand_len_chk CHECK (char_length(btrim(brand)) BETWEEN 1 AND 40),
  CONSTRAINT payment_methods_last4_digits_chk CHECK (last4 ~ '^\d{4}$'),
  CONSTRAINT payment_methods_exp_month_chk CHECK (exp_month BETWEEN 1 AND 12),
  CONSTRAINT payment_methods_exp_year_chk CHECK (exp_year BETWEEN 2024 AND 2099),
  CONSTRAINT payment_methods_cardholder_len_chk CHECK (char_length(btrim(cardholder_name)) BETWEEN 1 AND 120),
  CONSTRAINT payment_methods_token_len_chk CHECK (char_length(btrim(simulated_token)) >= 8),
  CONSTRAINT payment_methods_no_raw_pan_chk CHECK (simulated_token !~ '^\d{12,19}$')
);

CREATE INDEX IF NOT EXISTS payment_methods_user_id_idx
  ON public.payment_methods (user_id);

CREATE UNIQUE INDEX IF NOT EXISTS payment_methods_one_default_per_user_uidx
  ON public.payment_methods (user_id)
  WHERE is_default = true;

-- 3.6 Reservations (Nullable station_id/charger_id + snapshot fields preserve history)
CREATE TABLE IF NOT EXISTS public.reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  confirmation_code text NOT NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  station_id uuid REFERENCES public.stations(id) ON DELETE SET NULL,
  charger_id uuid REFERENCES public.chargers(id) ON DELETE SET NULL,
  vehicle_id uuid REFERENCES public.vehicles(id) ON DELETE SET NULL,
  payment_method_id uuid REFERENCES public.payment_methods(id) ON DELETE SET NULL,
  station_name_snapshot text,
  station_address_snapshot text,
  charger_port_id_snapshot text,
  charger_bay_code_snapshot text,
  price_per_kwh_snapshot numeric(6,2),
  start_time timestamptz NOT NULL,
  end_time timestamptz NOT NULL,
  duration_minutes integer NOT NULL,
  estimated_cost numeric(8,2) NOT NULL,
  pre_authorized_amount numeric(8,2) NOT NULL,
  pre_auth_reference text NOT NULL,
  pre_auth_status public.pre_auth_status NOT NULL DEFAULT 'authorized',
  status public.reservation_status NOT NULL DEFAULT 'reserved',
  fault_notice text,
  is_demo_seed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT reservations_confirmation_code_unique UNIQUE (confirmation_code),
  CONSTRAINT reservations_code_len_chk CHECK (char_length(btrim(confirmation_code)) BETWEEN 4 AND 32),
  CONSTRAINT reservations_time_order_chk CHECK (end_time > start_time),
  CONSTRAINT reservations_duration_chk CHECK (duration_minutes > 0 AND duration_minutes <= 1440),
  CONSTRAINT reservations_estimated_cost_chk CHECK (estimated_cost >= 0),
  CONSTRAINT reservations_preauth_amount_chk CHECK (pre_authorized_amount >= 0),
  CONSTRAINT reservations_preauth_ref_chk CHECK (char_length(btrim(pre_auth_reference)) >= 4),
  CONSTRAINT reservations_price_snapshot_chk CHECK (
    price_per_kwh_snapshot IS NULL OR (price_per_kwh_snapshot > 0 AND price_per_kwh_snapshot <= 20)
  ),
  -- Database-level concurrency guard: blocks overlapping active/upcoming bookings per charger
  CONSTRAINT reservations_no_overlap_excl
    EXCLUDE USING gist (
      charger_id WITH =,
      tstzrange(start_time, end_time, '[)') WITH &&
    )
    WHERE (charger_id IS NOT NULL AND status IN ('reserved', 'active'))
);

CREATE INDEX IF NOT EXISTS reservations_user_id_created_idx
  ON public.reservations (user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS reservations_charger_time_idx
  ON public.reservations (charger_id, start_time, end_time);

CREATE INDEX IF NOT EXISTS reservations_station_status_idx
  ON public.reservations (station_id, status);

CREATE INDEX IF NOT EXISTS reservations_status_start_idx
  ON public.reservations (status, start_time);

-- 3.7 Charging Sessions (Nullable station_id/charger_id + snapshots preserve history)
CREATE TABLE IF NOT EXISTS public.charging_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  reservation_id uuid REFERENCES public.reservations(id) ON DELETE SET NULL,
  user_id uuid NOT NULL REFERENCES public.profiles(id) ON DELETE RESTRICT,
  station_id uuid REFERENCES public.stations(id) ON DELETE SET NULL,
  charger_id uuid REFERENCES public.chargers(id) ON DELETE SET NULL,
  vehicle_id uuid REFERENCES public.vehicles(id) ON DELETE SET NULL,
  payment_method_id uuid REFERENCES public.payment_methods(id) ON DELETE SET NULL,
  station_name_snapshot text,
  charger_port_id_snapshot text,
  charger_bay_code_snapshot text,
  price_per_kwh_snapshot numeric(6,2),
  battery_capacity_kwh_snapshot numeric(6,2),
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  elapsed_seconds integer NOT NULL DEFAULT 0,
  energy_delivered_kwh numeric(8,4),
  current_power_kw numeric(6,2) NOT NULL DEFAULT 0,
  peak_power_kw numeric(6,2) NOT NULL DEFAULT 0,
  starting_soc numeric(5,2) NOT NULL DEFAULT 20,
  current_soc numeric(5,2) NOT NULL DEFAULT 20,
  total_cost numeric(8,2) NOT NULL DEFAULT 0,
  payment_reference text,
  payment_status public.session_payment_status NOT NULL DEFAULT 'pending',
  payment_error text,
  status public.session_status NOT NULL DEFAULT 'active',
  simulated_notice text NOT NULL DEFAULT 'Simulated IoT & Payment telemetry active.',
  manual_telemetry_override boolean NOT NULL DEFAULT false,
  is_demo_seed boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT charging_sessions_ended_after_start_chk CHECK (ended_at IS NULL OR ended_at >= started_at),
  CONSTRAINT charging_sessions_elapsed_nonneg_chk CHECK (elapsed_seconds >= 0),
  CONSTRAINT charging_sessions_energy_nonneg_chk CHECK (energy_delivered_kwh IS NULL OR energy_delivered_kwh >= 0),
  CONSTRAINT charging_sessions_current_power_nonneg_chk CHECK (current_power_kw >= 0),
  CONSTRAINT charging_sessions_peak_power_nonneg_chk CHECK (peak_power_kw >= 0),
  CONSTRAINT charging_sessions_starting_soc_range_chk CHECK (starting_soc >= 0 AND starting_soc <= 100),
  CONSTRAINT charging_sessions_current_soc_range_chk CHECK (current_soc >= 0 AND current_soc <= 100),
  CONSTRAINT charging_sessions_total_cost_nonneg_chk CHECK (total_cost >= 0),
  CONSTRAINT charging_sessions_price_snapshot_chk CHECK (
    price_per_kwh_snapshot IS NULL OR (price_per_kwh_snapshot > 0 AND price_per_kwh_snapshot <= 20)
  ),
  CONSTRAINT charging_sessions_battery_capacity_snapshot_chk CHECK (
    battery_capacity_kwh_snapshot IS NULL OR (battery_capacity_kwh_snapshot > 0 AND battery_capacity_kwh_snapshot <= 300)
  )
);

CREATE INDEX IF NOT EXISTS charging_sessions_user_id_started_idx
  ON public.charging_sessions (user_id, started_at DESC);

CREATE INDEX IF NOT EXISTS charging_sessions_station_started_idx
  ON public.charging_sessions (station_id, started_at DESC);

CREATE INDEX IF NOT EXISTS charging_sessions_charger_status_idx
  ON public.charging_sessions (charger_id, status);

CREATE INDEX IF NOT EXISTS charging_sessions_payment_status_idx
  ON public.charging_sessions (payment_status, status);

CREATE UNIQUE INDEX IF NOT EXISTS charging_sessions_one_active_per_charger_uidx
  ON public.charging_sessions (charger_id)
  WHERE status = 'active' AND charger_id IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS charging_sessions_one_per_reservation_uidx
  ON public.charging_sessions (reservation_id)
  WHERE reservation_id IS NOT NULL;

-- 3.8 Charger Flags / Maintenance Incidents (Nullable station_id/charger_id + snapshots)
CREATE TABLE IF NOT EXISTS public.charger_flags (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  charger_id uuid REFERENCES public.chargers(id) ON DELETE SET NULL,
  station_id uuid REFERENCES public.stations(id) ON DELETE SET NULL,
  station_name_snapshot text,
  charger_port_id_snapshot text,
  charger_bay_code_snapshot text,
  reported_by_user_id uuid REFERENCES public.profiles(id) ON DELETE SET NULL,
  reported_by_name text NOT NULL,
  reason text NOT NULL,
  maintenance_note text NOT NULL DEFAULT '',
  is_blocking_fault boolean NOT NULL DEFAULT false,
  resolved boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  resolved_at timestamptz,
  is_demo_seed boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT charger_flags_reporter_name_chk CHECK (char_length(btrim(reported_by_name)) >= 1),
  CONSTRAINT charger_flags_reason_len_chk CHECK (char_length(btrim(reason)) BETWEEN 3 AND 500),
  CONSTRAINT charger_flags_resolved_at_chk CHECK (resolved_at IS NULL OR resolved_at >= created_at)
);

CREATE INDEX IF NOT EXISTS charger_flags_charger_resolved_idx
  ON public.charger_flags (charger_id, resolved, is_blocking_fault);

CREATE INDEX IF NOT EXISTS charger_flags_station_created_idx
  ON public.charger_flags (station_id, created_at DESC);

CREATE INDEX IF NOT EXISTS charger_flags_reporter_idx
  ON public.charger_flags (reported_by_user_id);

-- 3.9 Persistent Audit Logs (`historical_records` — append-only immutable table)
CREATE TABLE IF NOT EXISTS public.historical_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  entity_type public.historical_entity_type NOT NULL,
  entity_id text NOT NULL,
  entity_label text NOT NULL,
  action public.historical_action_type NOT NULL,
  previous_values jsonb,
  new_values jsonb,
  "timestamp" timestamptz NOT NULL DEFAULT now(),
  source public.historical_source_type NOT NULL,
  actor_id text NOT NULL,
  actor_name text NOT NULL,
  note text,
  retry_count integer NOT NULL DEFAULT 0,
  unresolved_failure boolean NOT NULL DEFAULT false,
  CONSTRAINT historical_records_entity_id_chk CHECK (char_length(btrim(entity_id)) >= 1),
  CONSTRAINT historical_records_entity_label_chk CHECK (char_length(btrim(entity_label)) >= 1),
  CONSTRAINT historical_records_actor_id_chk CHECK (char_length(btrim(actor_id)) >= 1),
  CONSTRAINT historical_records_actor_name_chk CHECK (char_length(btrim(actor_name)) >= 1),
  CONSTRAINT historical_records_retry_nonneg_chk CHECK (retry_count >= 0)
);

CREATE INDEX IF NOT EXISTS historical_records_timestamp_idx
  ON public.historical_records ("timestamp" DESC);

CREATE INDEX IF NOT EXISTS historical_records_entity_idx
  ON public.historical_records (entity_type, entity_id, "timestamp" DESC);

CREATE INDEX IF NOT EXISTS historical_records_actor_source_idx
  ON public.historical_records (source, actor_id, "timestamp" DESC);

-- ----------------------------------------------------------------------------
-- 4. Security Helper Functions (SECURITY DEFINER + pinned search_path)
-- ----------------------------------------------------------------------------

CREATE OR REPLACE FUNCTION public.is_active_user()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.is_active_admin()
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM public.profiles p
    WHERE p.id = auth.uid()
      AND p.role = 'admin'
      AND p.status = 'active'
  );
$$;

CREATE OR REPLACE FUNCTION public.current_actor_name()
RETURNS text
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
  SELECT COALESCE(
    NULLIF(current_setting('app.actor_name', true), ''),
    (SELECT p.full_name FROM public.profiles p WHERE p.id = auth.uid()),
    CASE WHEN auth.uid() IS NULL THEN 'System' ELSE 'Authenticated User' END
  );
$$;

CREATE OR REPLACE FUNCTION public.current_change_source(p_default public.historical_source_type DEFAULT 'admin_ui')
RETURNS public.historical_source_type
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_raw text;
BEGIN
  v_raw := NULLIF(btrim(current_setting('app.change_source', true)), '');
  IF v_raw IS NULL THEN
    RETURN p_default;
  END IF;
  RETURN v_raw::public.historical_source_type;
EXCEPTION
  WHEN invalid_text_representation THEN
    RETURN p_default;
END;
$$;

-- ----------------------------------------------------------------------------
-- 5. Domain Integrity, Auth Registration & Audit Triggers
-- ----------------------------------------------------------------------------

-- 5.1 Generic updated_at timestamp trigger
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_updated_at ON public.profiles;
CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_stations_updated_at ON public.stations;
CREATE TRIGGER trg_stations_updated_at
  BEFORE UPDATE ON public.stations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_chargers_updated_at ON public.chargers;
CREATE TRIGGER trg_chargers_updated_at
  BEFORE UPDATE ON public.chargers
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_vehicles_updated_at ON public.vehicles;
CREATE TRIGGER trg_vehicles_updated_at
  BEFORE UPDATE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_payment_methods_updated_at ON public.payment_methods;
CREATE TRIGGER trg_payment_methods_updated_at
  BEFORE UPDATE ON public.payment_methods
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_reservations_updated_at ON public.reservations;
CREATE TRIGGER trg_reservations_updated_at
  BEFORE UPDATE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_charging_sessions_updated_at ON public.charging_sessions;
CREATE TRIGGER trg_charging_sessions_updated_at
  BEFORE UPDATE ON public.charging_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

DROP TRIGGER IF EXISTS trg_charger_flags_updated_at ON public.charger_flags;
CREATE TRIGGER trg_charger_flags_updated_at
  BEFORE UPDATE ON public.charger_flags
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5.2 Auto-create Driver profile on Supabase Auth signup (always role = 'driver', is_demo_seed = false)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_email text;
  v_full_name text;
  v_phone text;
BEGIN
  v_email := lower(btrim(COALESCE(NEW.email, '')));
  IF v_email = '' THEN
    RAISE EXCEPTION 'Cannot create ChargeSpot profile without an email address.';
  END IF;

  v_full_name := COALESCE(
    NULLIF(btrim(NEW.raw_user_meta_data ->> 'full_name'), ''),
    NULLIF(btrim(NEW.raw_user_meta_data ->> 'name'), ''),
    NULLIF(split_part(v_email, '@', 1), ''),
    'ChargeSpot Driver'
  );
  v_phone := left(COALESCE(btrim(NEW.raw_user_meta_data ->> 'phone'), ''), 32);

  -- Security: Always ignore any client-supplied role/status/seed metadata on registration.
  INSERT INTO public.profiles (id, email, full_name, phone, role, status, is_demo_seed)
  VALUES (NEW.id, v_email, left(v_full_name, 120), v_phone, 'driver', 'active', false)
  ON CONFLICT (id) DO NOTHING;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 5.3 Profile security guard: block privilege escalation, self-suspension, seed tampering & last-admin removal
CREATE OR REPLACE FUNCTION public.guard_profile_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_other_active_admins integer;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id THEN
    RAISE EXCEPTION 'Profile ID cannot be changed.';
  END IF;

  IF NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'Profile created_at timestamp is immutable.';
  END IF;

  NEW.email := lower(btrim(NEW.email));
  NEW.full_name := btrim(NEW.full_name);

  -- Enforce RBAC when executed inside an authenticated user JWT context
  IF v_uid IS NOT NULL THEN
    IF NEW.email IS DISTINCT FROM OLD.email AND NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Email changes must be handled via Supabase Auth verification.';
    END IF;

    IF (NEW.role IS DISTINCT FROM OLD.role OR NEW.status IS DISTINCT FROM OLD.status)
       AND NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Forbidden: Only active System Administrators can modify user roles or account status.';
    END IF;

    IF NEW.is_demo_seed IS DISTINCT FROM OLD.is_demo_seed AND NOT public.is_active_admin() THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized modification of is_demo_seed flag.';
    END IF;

    IF NEW.id = v_uid AND OLD.status = 'active' AND NEW.status = 'suspended' THEN
      RAISE EXCEPTION 'Administrators cannot suspend their own current account.';
    END IF;
  END IF;

  -- Always preserve at least one active System Administrator in the system
  IF OLD.role = 'admin' AND OLD.status = 'active'
     AND (NEW.role <> 'admin' OR NEW.status <> 'active') THEN
    SELECT count(*)
    INTO v_other_active_admins
    FROM public.profiles
    WHERE role = 'admin'
      AND status = 'active'
      AND id <> OLD.id;

    IF v_other_active_admins < 1 THEN
      RAISE EXCEPTION 'Cannot suspend or demote the last active System Administrator.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_guard_changes ON public.profiles;
CREATE TRIGGER trg_profiles_guard_changes
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.guard_profile_changes();

-- 5.3b Vehicle & Payment Method normalization / expiration / token guards
CREATE OR REPLACE FUNCTION public.guard_vehicle_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND auth.uid() IS NOT NULL AND NOT public.is_active_admin() THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Vehicle ownership cannot be reassigned.';
    END IF;
  END IF;

  NEW.make := btrim(NEW.make);
  NEW.model := btrim(NEW.model);
  NEW.license_plate := upper(btrim(NEW.license_plate));
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_vehicles_guard_write ON public.vehicles;
CREATE TRIGGER trg_vehicles_guard_write
  BEFORE INSERT OR UPDATE ON public.vehicles
  FOR EACH ROW EXECUTE FUNCTION public.guard_vehicle_write();

CREATE OR REPLACE FUNCTION public.guard_payment_method_write()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_cur_year integer := EXTRACT(YEAR FROM now())::integer;
  v_cur_month integer := EXTRACT(MONTH FROM now())::integer;
BEGIN
  IF TG_OP = 'UPDATE' AND auth.uid() IS NOT NULL AND NOT public.is_active_admin() THEN
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Payment method ownership cannot be reassigned.';
    END IF;
  END IF;

  NEW.brand := btrim(NEW.brand);
  NEW.cardholder_name := btrim(NEW.cardholder_name);
  NEW.last4 := btrim(NEW.last4);
  NEW.simulated_token := btrim(NEW.simulated_token);

  IF TG_OP = 'INSERT' OR NEW.exp_year IS DISTINCT FROM OLD.exp_year OR NEW.exp_month IS DISTINCT FROM OLD.exp_month THEN
    IF NEW.exp_year < v_cur_year OR (NEW.exp_year = v_cur_year AND NEW.exp_month < v_cur_month) THEN
      RAISE EXCEPTION 'Simulated payment method expiration date cannot be in the past.';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_payment_methods_guard_write ON public.payment_methods;
CREATE TRIGGER trg_payment_methods_guard_write
  BEFORE INSERT OR UPDATE ON public.payment_methods
  FOR EACH ROW EXECUTE FUNCTION public.guard_payment_method_write();

-- 5.4 Normalize stations/chargers, guard is_demo_seed, sync timestamps & reference price
CREATE OR REPLACE FUNCTION public.prepare_station_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_active_admin() AND NEW.is_demo_seed THEN
    RAISE EXCEPTION 'Forbidden: Unauthorized use of is_demo_seed flag.';
  END IF;

  NEW.name := btrim(NEW.name);
  NEW.address := btrim(NEW.address);
  NEW.city := btrim(NEW.city);
  NEW.operating_hours := btrim(NEW.operating_hours);
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_stations_prepare ON public.stations;
CREATE TRIGGER trg_stations_prepare
  BEFORE INSERT OR UPDATE ON public.stations
  FOR EACH ROW EXECUTE FUNCTION public.prepare_station_row();

CREATE OR REPLACE FUNCTION public.prepare_charger_row()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_active_admin() AND NEW.is_demo_seed THEN
    RAISE EXCEPTION 'Forbidden: Unauthorized use of is_demo_seed flag.';
  END IF;

  NEW.port_id := upper(btrim(NEW.port_id));
  NEW.bay_code := COALESCE(NULLIF(btrim(NEW.bay_code), ''), NEW.port_id);
  NEW.last_status_source := btrim(NEW.last_status_source);

  IF TG_OP = 'INSERT' THEN
    IF NEW.status NOT IN ('available', 'out_of_service') AND NOT NEW.is_demo_seed THEN
      RAISE EXCEPTION 'Initial operational status for a new charger must be available or out_of_service.';
    END IF;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      NEW.last_status_changed_at := now();
      NEW.last_telemetry_at := now();
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_chargers_prepare ON public.chargers;
CREATE TRIGGER trg_chargers_prepare
  BEFORE INSERT OR UPDATE ON public.chargers
  FOR EACH ROW EXECUTE FUNCTION public.prepare_charger_row();

CREATE OR REPLACE FUNCTION public.sync_station_reference_price()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_station_id uuid;
  v_min_price numeric(6,2);
BEGIN
  v_station_id := COALESCE(NEW.station_id, OLD.station_id);
  IF v_station_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT min(price_per_kwh)
  INTO v_min_price
  FROM public.chargers
  WHERE station_id = v_station_id;

  IF v_min_price IS NOT NULL THEN
    UPDATE public.stations
    SET price_per_kwh = v_min_price
    WHERE id = v_station_id
      AND price_per_kwh IS DISTINCT FROM v_min_price;
  END IF;

  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_chargers_sync_station_price ON public.chargers;
CREATE TRIGGER trg_chargers_sync_station_price
  AFTER INSERT OR UPDATE OF price_per_kwh, station_id OR DELETE ON public.chargers
  FOR EACH ROW EXECUTE FUNCTION public.sync_station_reference_price();

-- 5.5 Station & Charger deletion protection + snapshot archival before ON DELETE SET NULL
CREATE OR REPLACE FUNCTION public.guard_station_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_blocking_code text;
BEGIN
  SELECT r.confirmation_code
  INTO v_blocking_code
  FROM public.reservations r
  WHERE r.station_id = OLD.id
    AND r.status IN ('reserved', 'active')
  LIMIT 1;

  IF v_blocking_code IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot delete station "%" because it has active or upcoming reservations (e.g. %).', OLD.name, v_blocking_code;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.charging_sessions s
    WHERE s.station_id = OLD.id
      AND (s.status = 'active' OR s.payment_status = 'failed')
  ) THEN
    RAISE EXCEPTION 'Cannot delete station "%" while a charging session or failed payment settlement requires resolution.', OLD.name;
  END IF;

  -- Snapshot historical reservations before ON DELETE SET NULL clears station_id/charger_id
  UPDATE public.reservations r
  SET
    station_name_snapshot = COALESCE(r.station_name_snapshot, OLD.name),
    station_address_snapshot = COALESCE(r.station_address_snapshot, OLD.address || ', ' || OLD.city),
    charger_port_id_snapshot = COALESCE(r.charger_port_id_snapshot, c.port_id),
    charger_bay_code_snapshot = COALESCE(r.charger_bay_code_snapshot, c.bay_code),
    price_per_kwh_snapshot = COALESCE(r.price_per_kwh_snapshot, c.price_per_kwh, OLD.price_per_kwh)
  FROM public.chargers c
  WHERE r.station_id = OLD.id
    AND r.charger_id = c.id;

  UPDATE public.reservations r
  SET
    station_name_snapshot = COALESCE(r.station_name_snapshot, OLD.name),
    station_address_snapshot = COALESCE(r.station_address_snapshot, OLD.address || ', ' || OLD.city),
    price_per_kwh_snapshot = COALESCE(r.price_per_kwh_snapshot, OLD.price_per_kwh)
  WHERE r.station_id = OLD.id
    AND r.charger_id IS NULL;

  -- Snapshot historical charging sessions
  UPDATE public.charging_sessions s
  SET
    station_name_snapshot = COALESCE(s.station_name_snapshot, OLD.name),
    charger_port_id_snapshot = COALESCE(s.charger_port_id_snapshot, c.port_id),
    charger_bay_code_snapshot = COALESCE(s.charger_bay_code_snapshot, c.bay_code),
    price_per_kwh_snapshot = COALESCE(s.price_per_kwh_snapshot, c.price_per_kwh, OLD.price_per_kwh)
  FROM public.chargers c
  WHERE s.station_id = OLD.id
    AND s.charger_id = c.id;

  UPDATE public.charging_sessions s
  SET
    station_name_snapshot = COALESCE(s.station_name_snapshot, OLD.name),
    price_per_kwh_snapshot = COALESCE(s.price_per_kwh_snapshot, OLD.price_per_kwh)
  WHERE s.station_id = OLD.id
    AND s.charger_id IS NULL;

  -- Snapshot & archive charger flags
  UPDATE public.charger_flags f
  SET
    station_name_snapshot = COALESCE(f.station_name_snapshot, OLD.name),
    charger_port_id_snapshot = COALESCE(f.charger_port_id_snapshot, c.port_id),
    charger_bay_code_snapshot = COALESCE(f.charger_bay_code_snapshot, c.bay_code),
    resolved = true,
    resolved_at = COALESCE(f.resolved_at, now()),
    maintenance_note = CASE
      WHEN f.resolved THEN f.maintenance_note
      ELSE trim(both ' ' FROM f.maintenance_note || ' (Archived when station was deleted)')
    END
  FROM public.chargers c
  WHERE f.station_id = OLD.id
    AND f.charger_id = c.id;

  UPDATE public.charger_flags f
  SET
    station_name_snapshot = COALESCE(f.station_name_snapshot, OLD.name),
    resolved = true,
    resolved_at = COALESCE(f.resolved_at, now()),
    maintenance_note = CASE
      WHEN f.resolved THEN f.maintenance_note
      ELSE trim(both ' ' FROM f.maintenance_note || ' (Archived when station was deleted)')
    END
  WHERE f.station_id = OLD.id
    AND f.charger_id IS NULL;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_stations_guard_delete ON public.stations;
CREATE TRIGGER trg_stations_guard_delete
  BEFORE DELETE ON public.stations
  FOR EACH ROW EXECUTE FUNCTION public.guard_station_delete();

CREATE OR REPLACE FUNCTION public.guard_charger_delete()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_station_name text;
  v_station_address text;
  v_blocking_code text;
BEGIN
  SELECT r.confirmation_code
  INTO v_blocking_code
  FROM public.reservations r
  WHERE r.charger_id = OLD.id
    AND r.status IN ('reserved', 'active')
  LIMIT 1;

  IF v_blocking_code IS NOT NULL THEN
    RAISE EXCEPTION 'Cannot delete charger % while reservation % is active or upcoming.', OLD.port_id, v_blocking_code;
  END IF;

  IF EXISTS (
    SELECT 1
    FROM public.charging_sessions s
    WHERE s.charger_id = OLD.id
      AND (s.status = 'active' OR s.payment_status = 'failed')
  ) THEN
    RAISE EXCEPTION 'Cannot delete charger % while a charging session or pending payment settlement is active.', OLD.port_id;
  END IF;

  SELECT s.name, s.address || ', ' || s.city
  INTO v_station_name, v_station_address
  FROM public.stations s
  WHERE s.id = OLD.station_id;

  UPDATE public.reservations r
  SET
    station_name_snapshot = COALESCE(r.station_name_snapshot, v_station_name),
    station_address_snapshot = COALESCE(r.station_address_snapshot, v_station_address),
    charger_port_id_snapshot = COALESCE(r.charger_port_id_snapshot, OLD.port_id),
    charger_bay_code_snapshot = COALESCE(r.charger_bay_code_snapshot, OLD.bay_code),
    price_per_kwh_snapshot = COALESCE(r.price_per_kwh_snapshot, OLD.price_per_kwh)
  WHERE r.charger_id = OLD.id;

  UPDATE public.charging_sessions s
  SET
    station_name_snapshot = COALESCE(s.station_name_snapshot, v_station_name),
    charger_port_id_snapshot = COALESCE(s.charger_port_id_snapshot, OLD.port_id),
    charger_bay_code_snapshot = COALESCE(s.charger_bay_code_snapshot, OLD.bay_code),
    price_per_kwh_snapshot = COALESCE(s.price_per_kwh_snapshot, OLD.price_per_kwh)
  WHERE s.charger_id = OLD.id;

  UPDATE public.charger_flags f
  SET
    station_name_snapshot = COALESCE(f.station_name_snapshot, v_station_name),
    charger_port_id_snapshot = COALESCE(f.charger_port_id_snapshot, OLD.port_id),
    charger_bay_code_snapshot = COALESCE(f.charger_bay_code_snapshot, OLD.bay_code),
    resolved = true,
    resolved_at = COALESCE(f.resolved_at, now()),
    maintenance_note = CASE
      WHEN f.resolved THEN f.maintenance_note
      ELSE trim(both ' ' FROM f.maintenance_note || ' (Archived on charger deletion)')
    END
  WHERE f.charger_id = OLD.id;

  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS trg_chargers_guard_delete ON public.chargers;
CREATE TRIGGER trg_chargers_guard_delete
  BEFORE DELETE ON public.chargers
  FOR EACH ROW EXECUTE FUNCTION public.guard_charger_delete();

-- 5.6 Reservation state-machine, seed guard, compatibility & snapshot trigger
CREATE OR REPLACE FUNCTION public.guard_reservation_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_uid uuid := auth.uid();
BEGIN
  -- Prevent unauthorized demo seed flag usage
  IF v_uid IS NOT NULL AND NOT public.is_active_admin() THEN
    IF NEW.is_demo_seed THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized use of is_demo_seed flag.';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.is_demo_seed IS DISTINCT FROM OLD.is_demo_seed THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized modification of is_demo_seed flag.';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Reservation ID is immutable.';
    END IF;
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Reservation ownership cannot be reassigned.';
    END IF;
    IF NEW.confirmation_code IS DISTINCT FROM OLD.confirmation_code THEN
      RAISE EXCEPTION 'Reservation confirmation code is immutable.';
    END IF;

    -- Enforce valid reservation status state machine
    IF OLD.status IN ('completed', 'cancelled', 'no_show') AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Invalid reservation status transition: % is a terminal status.', OLD.status;
    END IF;
    IF OLD.status = 'active' AND NEW.status NOT IN ('active', 'completed') THEN
      RAISE EXCEPTION 'Invalid reservation status transition from active to %.', NEW.status;
    END IF;
    IF OLD.status = 'reserved' AND NEW.status NOT IN ('reserved', 'active', 'cancelled', 'no_show') THEN
      RAISE EXCEPTION 'Invalid reservation status transition from reserved to %.', NEW.status;
    END IF;

    -- Enforce valid pre-authorization status transitions
    IF OLD.pre_auth_status IN ('voided', 'captured') AND NEW.pre_auth_status IS DISTINCT FROM OLD.pre_auth_status THEN
      RAISE EXCEPTION 'Invalid pre-authorization status transition: % is terminal.', OLD.pre_auth_status;
    END IF;
    IF NEW.pre_auth_status = 'captured' AND NEW.status <> 'completed' THEN
      RAISE EXCEPTION 'Pre-authorization can only be captured when reservation is completed.';
    END IF;
  END IF;

  -- When creating or keeping an active/reserved booking, lock charger row to guard against concurrent status changes
  IF NEW.status IN ('reserved', 'active') THEN
    IF NEW.charger_id IS NULL OR NEW.station_id IS NULL THEN
      RAISE EXCEPTION 'Active or upcoming reservations require a valid station and charger port.';
    END IF;

    SELECT *
    INTO v_charger
    FROM public.chargers
    WHERE id = NEW.charger_id
    FOR SHARE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'Selected charger port does not exist.';
    END IF;

    IF v_charger.station_id <> NEW.station_id THEN
      RAISE EXCEPTION 'Selected charger port does not belong to the selected station.';
    END IF;

    IF TG_OP = 'INSERT' OR (TG_OP = 'UPDATE' AND (NEW.start_time IS DISTINCT FROM OLD.start_time OR NEW.charger_id IS DISTINCT FROM OLD.charger_id OR (OLD.status <> 'reserved' AND NEW.status = 'reserved'))) THEN
      IF v_charger.status = 'out_of_service' OR v_charger.has_blocking_fault THEN
        RAISE EXCEPTION 'Charger % is currently Out of Service or has a blocking fault and cannot be booked.', v_charger.port_id;
      END IF;
    END IF;

    IF (TG_OP = 'INSERT' AND NEW.status = 'reserved' AND NOT NEW.is_demo_seed)
       OR (TG_OP = 'UPDATE' AND NEW.status = 'reserved' AND NEW.vehicle_id IS DISTINCT FROM OLD.vehicle_id) THEN
      IF NEW.vehicle_id IS NULL THEN
        RAISE EXCEPTION 'A registered vehicle belonging to the driver is required.';
      END IF;

      SELECT * INTO v_vehicle
      FROM public.vehicles
      WHERE id = NEW.vehicle_id AND user_id = NEW.user_id;

      IF NOT FOUND THEN
        RAISE EXCEPTION 'A registered vehicle belonging to the driver is required.';
      END IF;

      IF v_vehicle.connector_type <> v_charger.connector_type THEN
        RAISE EXCEPTION 'Incompatible connector type: vehicle uses % while charger % requires %.',
          v_vehicle.connector_type, v_charger.port_id, v_charger.connector_type;
      END IF;
    END IF;

    IF TG_OP = 'INSERT' AND NEW.status = 'reserved' AND NOT NEW.is_demo_seed THEN
      IF NEW.start_time < now() THEN
        RAISE EXCEPTION 'Reservations cannot be scheduled in the past.';
      END IF;

      IF NEW.payment_method_id IS NULL OR NOT EXISTS (
        SELECT 1 FROM public.payment_methods pm WHERE pm.id = NEW.payment_method_id AND pm.user_id = NEW.user_id
      ) THEN
        RAISE EXCEPTION 'A saved simulated payment method belonging to the driver is required.';
      END IF;
    END IF;

    SELECT * INTO v_station FROM public.stations WHERE id = NEW.station_id;
    NEW.station_name_snapshot := COALESCE(NEW.station_name_snapshot, v_station.name);
    NEW.station_address_snapshot := COALESCE(NEW.station_address_snapshot, v_station.address || ', ' || v_station.city);
    NEW.charger_port_id_snapshot := COALESCE(NEW.charger_port_id_snapshot, v_charger.port_id);
    NEW.charger_bay_code_snapshot := COALESCE(NEW.charger_bay_code_snapshot, v_charger.bay_code);
    NEW.price_per_kwh_snapshot := COALESCE(NEW.price_per_kwh_snapshot, v_charger.price_per_kwh, v_station.price_per_kwh);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reservations_guard_write ON public.reservations;
CREATE TRIGGER trg_reservations_guard_write
  BEFORE INSERT OR UPDATE ON public.reservations
  FOR EACH ROW EXECUTE FUNCTION public.guard_reservation_write();

-- 5.7 Charging Session state-machine, seed guard, ownership & snapshot guard
CREATE OR REPLACE FUNCTION public.guard_charging_session_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_uid uuid := auth.uid();
BEGIN
  IF v_uid IS NOT NULL AND NOT public.is_active_admin() THEN
    IF NEW.is_demo_seed THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized use of is_demo_seed flag.';
    END IF;
    IF TG_OP = 'UPDATE' AND NEW.is_demo_seed IS DISTINCT FROM OLD.is_demo_seed THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized modification of is_demo_seed flag.';
    END IF;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NEW.id IS DISTINCT FROM OLD.id THEN
      RAISE EXCEPTION 'Charging session ID is immutable.';
    END IF;
    IF NEW.user_id IS DISTINCT FROM OLD.user_id THEN
      RAISE EXCEPTION 'Charging session ownership cannot be reassigned.';
    END IF;
    IF NEW.reservation_id IS DISTINCT FROM OLD.reservation_id THEN
      RAISE EXCEPTION 'Charging session reservation link cannot be reassigned.';
    END IF;

    -- Enforce valid charging session status state machine
    IF OLD.status = 'completed' AND NEW.status IS DISTINCT FROM OLD.status THEN
      RAISE EXCEPTION 'Invalid charging session status transition: completed is terminal.';
    END IF;

    IF OLD.status = 'flagged_missing_energy' AND NEW.status IS DISTINCT FROM OLD.status THEN
      IF NOT (NEW.status = 'completed' AND (v_uid IS NULL OR public.is_active_admin())) THEN
        RAISE EXCEPTION 'Only an active System Administrator can resolve a flagged_missing_energy session.';
      END IF;
    END IF;

    IF NEW.status = 'completed' AND NEW.payment_status <> 'paid' THEN
      RAISE EXCEPTION 'Charging session cannot transition to completed while payment_status is %.', NEW.payment_status;
    END IF;

    IF NEW.status = 'flagged_missing_energy' AND (NEW.payment_status <> 'flagged_review' OR NEW.energy_delivered_kwh IS NOT NULL) THEN
      RAISE EXCEPTION 'flagged_missing_energy sessions must have payment_status = flagged_review and NULL energy_delivered_kwh.';
    END IF;

    -- Enforce valid payment_status transitions
    IF OLD.payment_status = 'paid' AND NEW.payment_status IS DISTINCT FROM 'paid' THEN
      RAISE EXCEPTION 'Invalid session payment_status transition: paid is terminal.';
    END IF;

    IF OLD.payment_status = 'flagged_review' AND NEW.payment_status NOT IN ('flagged_review', 'paid') THEN
      RAISE EXCEPTION 'Invalid session payment_status transition from flagged_review to %.', NEW.payment_status;
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.charger_id IS NOT NULL THEN
      SELECT * INTO v_charger FROM public.chargers WHERE id = NEW.charger_id;
    END IF;
    IF NEW.station_id IS NOT NULL THEN
      SELECT * INTO v_station FROM public.stations WHERE id = NEW.station_id;
    END IF;
    IF NEW.vehicle_id IS NOT NULL THEN
      SELECT * INTO v_vehicle FROM public.vehicles WHERE id = NEW.vehicle_id;
    END IF;

    NEW.station_name_snapshot := COALESCE(NEW.station_name_snapshot, v_station.name);
    NEW.charger_port_id_snapshot := COALESCE(NEW.charger_port_id_snapshot, v_charger.port_id);
    NEW.charger_bay_code_snapshot := COALESCE(NEW.charger_bay_code_snapshot, v_charger.bay_code);
    NEW.price_per_kwh_snapshot := COALESCE(NEW.price_per_kwh_snapshot, v_charger.price_per_kwh, v_station.price_per_kwh);
    NEW.battery_capacity_kwh_snapshot := COALESCE(NEW.battery_capacity_kwh_snapshot, v_vehicle.battery_capacity_kwh);
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_charging_sessions_guard_write ON public.charging_sessions;
CREATE TRIGGER trg_charging_sessions_guard_write
  BEFORE INSERT OR UPDATE ON public.charging_sessions
  FOR EACH ROW EXECUTE FUNCTION public.guard_charging_session_write();

-- 5.7b Capture flag snapshots, guard is_demo_seed, & sync charger flag indicators
CREATE OR REPLACE FUNCTION public.guard_charger_flag_write()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_active_admin() THEN
    IF NEW.is_demo_seed THEN
      RAISE EXCEPTION 'Forbidden: Unauthorized use of is_demo_seed flag.';
    END IF;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.charger_id IS NOT NULL THEN
      SELECT * INTO v_charger FROM public.chargers WHERE id = NEW.charger_id;
    END IF;
    IF NEW.station_id IS NOT NULL THEN
      SELECT * INTO v_station FROM public.stations WHERE id = NEW.station_id;
    END IF;

    NEW.station_name_snapshot := COALESCE(NEW.station_name_snapshot, v_station.name);
    NEW.charger_port_id_snapshot := COALESCE(NEW.charger_port_id_snapshot, v_charger.port_id);
    NEW.charger_bay_code_snapshot := COALESCE(NEW.charger_bay_code_snapshot, v_charger.bay_code);
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.resolved AND NOT OLD.resolved THEN
      NEW.resolved_at := COALESCE(NEW.resolved_at, now());
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_charger_flags_guard_insert ON public.charger_flags;
DROP TRIGGER IF EXISTS trg_charger_flags_guard_write ON public.charger_flags;
CREATE TRIGGER trg_charger_flags_guard_write
  BEFORE INSERT OR UPDATE ON public.charger_flags
  FOR EACH ROW EXECUTE FUNCTION public.guard_charger_flag_write();

CREATE OR REPLACE FUNCTION public.sync_charger_on_flag_insert()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  IF NEW.charger_id IS NOT NULL AND NEW.resolved = false THEN
    UPDATE public.chargers
    SET
      is_flagged = true,
      has_blocking_fault = (has_blocking_fault OR NEW.is_blocking_fault),
      last_telemetry_at = now()
    WHERE id = NEW.charger_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_charger_flags_sync_charger ON public.charger_flags;
CREATE TRIGGER trg_charger_flags_sync_charger
  AFTER INSERT ON public.charger_flags
  FOR EACH ROW EXECUTE FUNCTION public.sync_charger_on_flag_insert();

-- 5.8 Persistent Audit Trail Triggers & Immutability Guard
CREATE OR REPLACE FUNCTION public.prevent_historical_record_mutation()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = public, pg_temp
AS $$
BEGIN
  RAISE EXCEPTION 'historical_records is append-only; % operations are prohibited.', TG_OP;
END;
$$;

DROP TRIGGER IF EXISTS trg_historical_records_immutable ON public.historical_records;
CREATE TRIGGER trg_historical_records_immutable
  BEFORE UPDATE OR DELETE ON public.historical_records
  FOR EACH ROW EXECUTE FUNCTION public.prevent_historical_record_mutation();

DROP TRIGGER IF EXISTS trg_historical_records_no_truncate ON public.historical_records;
CREATE TRIGGER trg_historical_records_no_truncate
  BEFORE TRUNCATE ON public.historical_records
  FOR EACH STATEMENT EXECUTE FUNCTION public.prevent_historical_record_mutation();

CREATE OR REPLACE FUNCTION public.audit_station_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_actor_id text := COALESCE(NULLIF(current_setting('app.actor_id', true), ''), auth.uid()::text, 'system');
  v_actor_name text := public.current_actor_name();
  v_source public.historical_source_type := public.current_change_source('admin_ui');
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'station',
      NEW.id::text,
      NEW.name,
      'create',
      NULL,
      jsonb_build_object(
        'name', NEW.name,
        'address', NEW.address,
        'city', NEW.city,
        'latitude', NEW.latitude,
        'longitude', NEW.longitude,
        'operating_hours', NEW.operating_hours
      ),
      v_source,
      v_actor_id,
      v_actor_name,
      'Created charging station.'
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF ROW(OLD.name, OLD.address, OLD.city, OLD.latitude, OLD.longitude, OLD.distance_km, OLD.operating_hours, OLD.amenities)
       IS DISTINCT FROM
       ROW(NEW.name, NEW.address, NEW.city, NEW.latitude, NEW.longitude, NEW.distance_km, NEW.operating_hours, NEW.amenities) THEN
      INSERT INTO public.historical_records (
        entity_type, entity_id, entity_label, action,
        previous_values, new_values, source, actor_id, actor_name
      ) VALUES (
        'station',
        NEW.id::text,
        NEW.name,
        'update',
        jsonb_build_object(
          'name', OLD.name,
          'address', OLD.address,
          'city', OLD.city,
          'latitude', OLD.latitude,
          'longitude', OLD.longitude,
          'distance_km', OLD.distance_km,
          'operating_hours', OLD.operating_hours
        ),
        jsonb_build_object(
          'name', NEW.name,
          'address', NEW.address,
          'city', NEW.city,
          'latitude', NEW.latitude,
          'longitude', NEW.longitude,
          'distance_km', NEW.distance_km,
          'operating_hours', NEW.operating_hours
        ),
        v_source,
        v_actor_id,
        v_actor_name
      );
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'station',
      OLD.id::text,
      OLD.name,
      'delete',
      jsonb_build_object(
        'name', OLD.name,
        'address', OLD.address,
        'city', OLD.city,
        'operating_hours', OLD.operating_hours
      ),
      NULL,
      v_source,
      v_actor_id,
      v_actor_name,
      'Deleted station; historical reservations and charging sessions preserved.'
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_stations_audit ON public.stations;
CREATE TRIGGER trg_stations_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.stations
  FOR EACH ROW EXECUTE FUNCTION public.audit_station_changes();

CREATE OR REPLACE FUNCTION public.audit_charger_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_actor_id text := COALESCE(NULLIF(current_setting('app.actor_id', true), ''), auth.uid()::text, 'system');
  v_actor_name text := public.current_actor_name();
  v_source public.historical_source_type := public.current_change_source('admin_ui');
  v_station_name text;
  v_action public.historical_action_type;
BEGIN
  SELECT s.name INTO v_station_name
  FROM public.stations s
  WHERE s.id = COALESCE(NEW.station_id, OLD.station_id);

  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name
    ) VALUES (
      'charger',
      NEW.id::text,
      COALESCE(v_station_name, 'Station') || ' · ' || NEW.port_id,
      'create',
      NULL,
      jsonb_build_object(
        'port_id', NEW.port_id,
        'bay_code', NEW.bay_code,
        'connector_type', NEW.connector_type,
        'charging_type', NEW.charging_type,
        'max_power_kw', NEW.max_power_kw,
        'price_per_kwh', NEW.price_per_kwh,
        'status', NEW.status
      ),
      v_source,
      v_actor_id,
      v_actor_name
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' THEN
    IF NEW.status IS DISTINCT FROM OLD.status THEN
      v_action := 'status_change';
      IF NEW.last_status_source ILIKE '%Simulated IoT%' THEN
        v_source := 'simulated_iot';
        v_actor_id := 'simulated-iot-service';
        v_actor_name := 'Simulated IoT Service';
      ELSIF NEW.last_status_source ILIKE '%System Reconciliation%' THEN
        v_source := 'system_reconciliation';
        v_actor_id := 'system-reconciliation';
        v_actor_name := 'System Reconciliation';
      END IF;
    ELSE
      v_action := 'update';
    END IF;

    IF ROW(OLD.port_id, OLD.bay_code, OLD.connector_type, OLD.charging_type, OLD.max_power_kw, OLD.price_per_kwh, OLD.status, OLD.is_flagged, OLD.has_blocking_fault, OLD.iot_online)
       IS DISTINCT FROM
       ROW(NEW.port_id, NEW.bay_code, NEW.connector_type, NEW.charging_type, NEW.max_power_kw, NEW.price_per_kwh, NEW.status, NEW.is_flagged, NEW.has_blocking_fault, NEW.iot_online) THEN
      INSERT INTO public.historical_records (
        entity_type, entity_id, entity_label, action,
        previous_values, new_values, source, actor_id, actor_name
      ) VALUES (
        'charger',
        NEW.id::text,
        COALESCE(v_station_name, 'Station') || ' · ' || NEW.port_id,
        v_action,
        jsonb_build_object(
          'port_id', OLD.port_id,
          'bay_code', OLD.bay_code,
          'connector_type', OLD.connector_type,
          'charging_type', OLD.charging_type,
          'max_power_kw', OLD.max_power_kw,
          'price_per_kwh', OLD.price_per_kwh,
          'status', OLD.status,
          'is_flagged', OLD.is_flagged,
          'has_blocking_fault', OLD.has_blocking_fault,
          'iot_online', OLD.iot_online
        ),
        jsonb_build_object(
          'port_id', NEW.port_id,
          'bay_code', NEW.bay_code,
          'connector_type', NEW.connector_type,
          'charging_type', NEW.charging_type,
          'max_power_kw', NEW.max_power_kw,
          'price_per_kwh', NEW.price_per_kwh,
          'status', NEW.status,
          'is_flagged', NEW.is_flagged,
          'has_blocking_fault', NEW.has_blocking_fault,
          'iot_online', NEW.iot_online
        ),
        v_source,
        v_actor_id,
        v_actor_name
      );
    END IF;
    RETURN NEW;
  ELSIF TG_OP = 'DELETE' THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'charger',
      OLD.id::text,
      COALESCE(v_station_name, 'Station') || ' · ' || OLD.port_id,
      'delete',
      jsonb_build_object(
        'port_id', OLD.port_id,
        'bay_code', OLD.bay_code,
        'connector_type', OLD.connector_type,
        'charging_type', OLD.charging_type,
        'max_power_kw', OLD.max_power_kw,
        'price_per_kwh', OLD.price_per_kwh,
        'status', OLD.status
      ),
      NULL,
      v_source,
      v_actor_id,
      v_actor_name,
      'Deleted charger port; historical bookings and sessions preserved.'
    );
    RETURN OLD;
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_chargers_audit ON public.chargers;
CREATE TRIGGER trg_chargers_audit
  AFTER INSERT OR UPDATE OR DELETE ON public.chargers
  FOR EACH ROW EXECUTE FUNCTION public.audit_charger_changes();

CREATE OR REPLACE FUNCTION public.audit_profile_governance_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_actor_id text := COALESCE(NULLIF(current_setting('app.actor_id', true), ''), auth.uid()::text, 'system');
  v_actor_name text := public.current_actor_name();
  v_source public.historical_source_type := public.current_change_source('admin_ui');
BEGIN
  IF NEW.role IS DISTINCT FROM OLD.role THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name
    ) VALUES (
      'user',
      NEW.id::text,
      NEW.full_name || ' (' || NEW.email || ')',
      'role_change',
      jsonb_build_object('role', OLD.role),
      jsonb_build_object('role', NEW.role),
      v_source,
      v_actor_id,
      v_actor_name
    );
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'user',
      NEW.id::text,
      NEW.full_name || ' (' || NEW.email || ')',
      'account_status_change',
      jsonb_build_object('status', OLD.status),
      jsonb_build_object('status', NEW.status),
      v_source,
      v_actor_id,
      v_actor_name,
      CASE WHEN NEW.status = 'suspended' THEN 'Account suspended.' ELSE 'Account reactivated.' END
    );
  END IF;

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_profiles_audit ON public.profiles;
CREATE TRIGGER trg_profiles_audit
  AFTER UPDATE OF role, status ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.audit_profile_governance_changes();

CREATE OR REPLACE FUNCTION public.audit_charger_flag_changes()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_actor_id text := COALESCE(auth.uid()::text, COALESCE(NEW.reported_by_user_id::text, 'system'));
  v_actor_name text := public.current_actor_name();
  v_label text := COALESCE(NEW.station_name_snapshot, 'Station') || ' · ' || COALESCE(NEW.charger_port_id_snapshot, COALESCE(NEW.charger_id::text, NEW.id::text));
BEGIN
  IF TG_OP = 'INSERT' THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'flag',
      NEW.id::text,
      v_label,
      'flag_reported',
      NULL,
      jsonb_build_object(
        'charger_id', NEW.charger_id,
        'is_blocking_fault', NEW.is_blocking_fault,
        'resolved', NEW.resolved
      ),
      'driver_report',
      v_actor_id,
      COALESCE(NULLIF(v_actor_name, 'System'), NEW.reported_by_name),
      NEW.reason
    );
    RETURN NEW;
  ELSIF TG_OP = 'UPDATE' AND OLD.resolved = false AND NEW.resolved = true THEN
    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'flag',
      NEW.id::text,
      v_label,
      'flag_resolved',
      jsonb_build_object('resolved', OLD.resolved, 'is_blocking_fault', OLD.is_blocking_fault),
      jsonb_build_object('resolved', NEW.resolved, 'is_blocking_fault', NEW.is_blocking_fault),
      'admin_ui',
      v_actor_id,
      v_actor_name,
      NULLIF(NEW.maintenance_note, '')
    );
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_charger_flags_audit ON public.charger_flags;
CREATE TRIGGER trg_charger_flags_audit
  AFTER INSERT OR UPDATE OF resolved ON public.charger_flags
  FOR EACH ROW EXECUTE FUNCTION public.audit_charger_flag_changes();

-- ----------------------------------------------------------------------------
-- 6. Transactional Business Logic & Reconciliation RPCs (SECURITY DEFINER)
-- ----------------------------------------------------------------------------

-- 6.1 Internal & public reconciliation: expire no-shows, void pre-auths, release holds
CREATE OR REPLACE FUNCTION public.reconcile_expired_reservations_internal()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_prev_source text := current_setting('app.change_source', true);
  v_prev_actor_id text := current_setting('app.actor_id', true);
  v_prev_actor_name text := current_setting('app.actor_name', true);
  v_expired_row record;
  v_expired_count integer := 0;
  v_released_count integer := 0;
  v_reserved_count integer := 0;
  v_occupied_count integer := 0;
  v_charger record;
  v_has_active_session boolean;
  v_has_imminent_hold boolean;
BEGIN
  PERFORM set_config('app.change_source', 'system_reconciliation', true);
  PERFORM set_config('app.actor_id', 'system-reconciliation', true);
  PERFORM set_config('app.actor_name', 'System Reconciliation', true);

  -- 1. Expire unattended reservations (> 10 minutes past start_time) & void simulated pre-auth
  FOR v_expired_row IN
    SELECT r.id, r.confirmation_code, r.pre_auth_status, r.pre_auth_reference
    FROM public.reservations r
    WHERE r.status = 'reserved'
      AND now() > r.start_time + interval '10 minutes'
    FOR UPDATE SKIP LOCKED
  LOOP
    UPDATE public.reservations
    SET
      status = 'no_show',
      pre_auth_status = CASE
        WHEN pre_auth_status = 'authorized' THEN 'voided'::public.pre_auth_status
        ELSE pre_auth_status
      END
    WHERE id = v_expired_row.id;

    INSERT INTO public.historical_records (
      entity_type, entity_id, entity_label, action,
      previous_values, new_values, source, actor_id, actor_name, note
    ) VALUES (
      'system',
      v_expired_row.id::text,
      v_expired_row.confirmation_code,
      'status_change',
      jsonb_build_object('status', 'reserved', 'pre_auth_status', v_expired_row.pre_auth_status),
      jsonb_build_object('status', 'no_show', 'pre_auth_status', 'voided'),
      'system_reconciliation',
      'system-reconciliation',
      'System Reconciliation',
      'Check-in window (+10 min) expired; marked no_show and voided simulated pre-authorization (' || v_expired_row.pre_auth_reference || ').'
    );

    v_expired_count := v_expired_count + 1;
  END LOOP;

  -- 2. Sync fault notices on upcoming reserved bookings
  UPDATE public.reservations r
  SET fault_notice = CASE
    WHEN c.status = 'out_of_service' THEN
      'This charger is currently Out of Service due to a hardware fault. You may cancel with $0 fee.'
    WHEN c.has_blocking_fault THEN
      'This charger has an unresolved blocking safety fault. You may cancel with $0 fee.'
    ELSE NULL
  END
  FROM public.chargers c
  WHERE r.charger_id = c.id
    AND r.status = 'reserved'
    AND r.fault_notice IS DISTINCT FROM (
      CASE
        WHEN c.status = 'out_of_service' THEN
          'This charger is currently Out of Service due to a hardware fault. You may cancel with $0 fee.'
        WHEN c.has_blocking_fault THEN
          'This charger has an unresolved blocking safety fault. You may cancel with $0 fee.'
        ELSE NULL
      END
    );

  -- 3. Reconcile charger hold / occupancy states (skipping out_of_service)
  FOR v_charger IN
    SELECT c.id, c.status
    FROM public.chargers c
    WHERE c.status <> 'out_of_service'
    FOR UPDATE
  LOOP
    SELECT EXISTS (
      SELECT 1 FROM public.charging_sessions s
      WHERE s.charger_id = v_charger.id AND s.status = 'active'
    ) INTO v_has_active_session;

    IF v_has_active_session THEN
      IF v_charger.status <> 'occupied' THEN
        UPDATE public.chargers
        SET
          status = 'occupied',
          last_status_source = 'System Reconciliation (Active Session)',
          last_status_changed_at = now(),
          last_telemetry_at = now()
        WHERE id = v_charger.id;
        v_occupied_count := v_occupied_count + 1;
      END IF;
      CONTINUE;
    END IF;

    SELECT EXISTS (
      SELECT 1 FROM public.reservations r
      WHERE r.charger_id = v_charger.id
        AND r.status = 'reserved'
        AND now() >= r.start_time - interval '2 hours'
        AND now() <= r.start_time + interval '10 minutes'
    ) INTO v_has_imminent_hold;

    IF v_has_imminent_hold THEN
      IF v_charger.status <> 'reserved' THEN
        UPDATE public.chargers
        SET
          status = 'reserved',
          last_status_source = 'System Reconciliation (Reservation Hold)',
          last_status_changed_at = now(),
          last_telemetry_at = now()
        WHERE id = v_charger.id;
        v_reserved_count := v_reserved_count + 1;
      END IF;
      CONTINUE;
    END IF;

    IF v_charger.status IN ('reserved', 'occupied') THEN
      UPDATE public.chargers
      SET
        status = 'available',
        last_status_source = 'System Reconciliation (Hold Released)',
        last_status_changed_at = now(),
        last_telemetry_at = now()
      WHERE id = v_charger.id;
      v_released_count := v_released_count + 1;
    END IF;
  END LOOP;

  -- Restore prior session GUC settings
  PERFORM set_config('app.change_source', COALESCE(v_prev_source, ''), true);
  PERFORM set_config('app.actor_id', COALESCE(v_prev_actor_id, ''), true);
  PERFORM set_config('app.actor_name', COALESCE(v_prev_actor_name, ''), true);

  RETURN jsonb_build_object(
    'expired_no_shows', v_expired_count,
    'voided_pre_auths', v_expired_count,
    'released_chargers', v_released_count,
    'reserved_chargers', v_reserved_count,
    'occupied_chargers', v_occupied_count,
    'reconciled_at', now()
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.reconcile_expired_reservations()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Forbidden: Active account required to run reconciliation.';
  END IF;

  RETURN public.reconcile_expired_reservations_internal();
END;
$$;

-- 6.2 Create Reservation RPC (UC05, UC06, UC08 — server-calculated pricing & pre-auth)
CREATE OR REPLACE FUNCTION public.create_reservation(
  p_station_id uuid,
  p_charger_id uuid,
  p_vehicle_id uuid,
  p_payment_method_id uuid,
  p_start_time timestamptz,
  p_duration_minutes integer,
  p_gateway_behavior text DEFAULT 'approve'
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_station public.stations%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_pm public.payment_methods%ROWTYPE;
  v_end_time timestamptz;
  v_rate numeric(6,2);
  v_est_kwh numeric(10,4);
  v_est_cost numeric(8,2);
  v_conf_code text;
  v_pre_auth_ref text;
  v_created public.reservations;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required to reserve a charger.';
  END IF;

  IF p_gateway_behavior NOT IN ('approve', 'decline', 'timeout') THEN
    RAISE EXCEPTION 'Invalid simulated payment gateway behavior.';
  END IF;

  IF p_duration_minutes IS NULL OR p_duration_minutes <= 0 OR p_duration_minutes > 1440 THEN
    RAISE EXCEPTION 'Reservation duration must be between 1 and 1440 minutes.';
  END IF;

  IF p_start_time IS NULL OR p_start_time < now() THEN
    RAISE EXCEPTION 'Reservations cannot be scheduled in the past.';
  END IF;

  v_end_time := p_start_time + make_interval(mins => p_duration_minutes);

  -- Reconcile expired no-shows & stale holds before checking availability
  PERFORM public.reconcile_expired_reservations_internal();

  -- Lock target charger row first to serialize concurrent booking & maintenance checks
  SELECT * INTO v_charger
  FROM public.chargers
  WHERE id = p_charger_id
  FOR UPDATE;

  IF NOT FOUND OR v_charger.station_id <> p_station_id THEN
    RAISE EXCEPTION 'Selected station or charger port was not found.';
  END IF;

  SELECT * INTO v_station
  FROM public.stations
  WHERE id = p_station_id;

  IF v_charger.status = 'out_of_service' THEN
    RAISE EXCEPTION '% (%) is currently Out of Service and cannot be reserved.', v_charger.port_id, v_charger.bay_code;
  END IF;

  IF v_charger.has_blocking_fault THEN
    RAISE EXCEPTION '% (%) has a blocking safety fault and cannot be reserved.', v_charger.port_id, v_charger.bay_code;
  END IF;

  -- Validate vehicle ownership & connector compatibility
  SELECT * INTO v_vehicle
  FROM public.vehicles
  WHERE id = p_vehicle_id AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'A registered vehicle belonging to your account is required.';
  END IF;

  IF v_vehicle.connector_type <> v_charger.connector_type THEN
    RAISE EXCEPTION 'Connector mismatch: % requires %, but selected vehicle uses %.',
      v_charger.port_id, v_charger.connector_type, v_vehicle.connector_type;
  END IF;

  -- Validate payment method ownership & expiration
  SELECT * INTO v_pm
  FROM public.payment_methods
  WHERE id = p_payment_method_id AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'A saved simulated payment method belonging to your account is required.';
  END IF;

  IF v_pm.exp_year < EXTRACT(YEAR FROM now())::integer
     OR (v_pm.exp_year = EXTRACT(YEAR FROM now())::integer AND v_pm.exp_month < EXTRACT(MONTH FROM now())::integer) THEN
    RAISE EXCEPTION 'Selected simulated payment method is expired.';
  END IF;

  -- Reject immediate booking if charger currently has an active charging session
  IF p_start_time < now() + interval '30 minutes' AND EXISTS (
    SELECT 1 FROM public.charging_sessions s
    WHERE s.charger_id = v_charger.id AND s.status = 'active'
  ) THEN
    RAISE EXCEPTION '% is currently Occupied. Choose a later time slot or another port.', v_charger.port_id;
  END IF;

  -- Explicit overlap check (backed atomically by `reservations_no_overlap_excl`)
  IF EXISTS (
    SELECT 1 FROM public.reservations r
    WHERE r.charger_id = v_charger.id
      AND r.status IN ('reserved', 'active')
      AND tstzrange(r.start_time, r.end_time, '[)') && tstzrange(p_start_time, v_end_time, '[)')
  ) THEN
    RAISE EXCEPTION '% already has a reservation overlapping this time window.', v_charger.port_id;
  END IF;

  -- Server-side cost & pre-authorization calculation
  v_rate := COALESCE(NULLIF(v_charger.price_per_kwh, 0), NULLIF(v_station.price_per_kwh, 0), 0.40);
  v_est_kwh := LEAST((v_charger.max_power_kw * 0.45 * p_duration_minutes) / 60.0, v_vehicle.battery_capacity_kwh);
  v_est_cost := round((v_est_kwh * v_rate)::numeric, 2);

  -- Simulated pre-authorization gateway outcomes (never creates booking on failure)
  IF p_gateway_behavior = 'decline' OR v_pm.last4 = '0000' THEN
    RAISE EXCEPTION 'Simulated payment authorization declined for % •••• %. No reservation was created.', v_pm.brand, v_pm.last4;
  END IF;

  IF p_gateway_behavior = 'timeout' THEN
    RAISE EXCEPTION 'Simulated payment gateway timed out before confirming pre-authorization. Please try again.';
  END IF;

  LOOP
    v_conf_code := 'CS-' || lpad((floor(random() * 900000) + 100000)::integer::text, 6, '0');
    EXIT WHEN NOT EXISTS (SELECT 1 FROM public.reservations WHERE confirmation_code = v_conf_code);
  END LOOP;

  v_pre_auth_ref := 'SIM-AUTH-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8));

  INSERT INTO public.reservations (
    confirmation_code,
    user_id,
    station_id,
    charger_id,
    vehicle_id,
    payment_method_id,
    station_name_snapshot,
    station_address_snapshot,
    charger_port_id_snapshot,
    charger_bay_code_snapshot,
    price_per_kwh_snapshot,
    start_time,
    end_time,
    duration_minutes,
    estimated_cost,
    pre_authorized_amount,
    pre_auth_reference,
    pre_auth_status,
    status,
    is_demo_seed
  ) VALUES (
    v_conf_code,
    v_uid,
    v_station.id,
    v_charger.id,
    v_vehicle.id,
    v_pm.id,
    v_station.name,
    v_station.address || ', ' || v_station.city,
    v_charger.port_id,
    v_charger.bay_code,
    v_rate,
    p_start_time,
    v_end_time,
    p_duration_minutes,
    v_est_cost,
    v_est_cost,
    v_pre_auth_ref,
    'authorized',
    'reserved',
    false
  )
  RETURNING * INTO v_created;

  PERFORM public.reconcile_expired_reservations_internal();

  RETURN v_created;
END;
$$;

-- 6.3 Modify Reservation RPC (UC09 — enforces 30-min cutoff, ownership, compatibility & overlap)
CREATE OR REPLACE FUNCTION public.modify_reservation(
  p_reservation_id uuid,
  p_start_time timestamptz,
  p_duration_minutes integer,
  p_vehicle_id uuid
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_existing public.reservations%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_new_end timestamptz;
  v_rate numeric(6,2);
  v_est_kwh numeric(10,4);
  v_est_cost numeric(8,2);
  v_updated public.reservations;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required.';
  END IF;

  PERFORM public.reconcile_expired_reservations_internal();

  SELECT * INTO v_existing
  FROM public.reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation record not found.';
  END IF;

  IF v_existing.user_id <> v_uid THEN
    RAISE EXCEPTION 'Forbidden: You may only modify your own reservations.';
  END IF;

  IF v_existing.status <> 'reserved' THEN
    RAISE EXCEPTION 'Only Reserved bookings can be modified (current status: %).', v_existing.status;
  END IF;

  -- Enforce 30-minute modification cutoff relative to original start time
  IF v_existing.start_time - now() < interval '30 minutes' THEN
    RAISE EXCEPTION 'Modifications require at least 30 minutes remaining before the original start time.';
  END IF;

  IF p_start_time IS NULL OR p_start_time < now() THEN
    RAISE EXCEPTION 'New reservation start time cannot be in the past.';
  END IF;

  IF p_duration_minutes IS NULL OR p_duration_minutes <= 0 OR p_duration_minutes > 1440 THEN
    RAISE EXCEPTION 'Reservation duration must be between 1 and 1440 minutes.';
  END IF;

  v_new_end := p_start_time + make_interval(mins => p_duration_minutes);

  SELECT * INTO v_charger
  FROM public.chargers
  WHERE id = v_existing.charger_id
  FOR SHARE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Associated charger port no longer exists.';
  END IF;

  SELECT * INTO v_station
  FROM public.stations
  WHERE id = v_existing.station_id;

  IF v_charger.status = 'out_of_service' OR v_charger.has_blocking_fault THEN
    RAISE EXCEPTION '% is currently unavailable due to a fault or Out of Service status.', v_charger.port_id;
  END IF;

  SELECT * INTO v_vehicle
  FROM public.vehicles
  WHERE id = p_vehicle_id AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Select a valid registered vehicle belonging to your account.';
  END IF;

  IF v_vehicle.connector_type <> v_charger.connector_type THEN
    RAISE EXCEPTION 'Connector mismatch: % requires %, but selected vehicle uses %.',
      v_charger.port_id, v_charger.connector_type, v_vehicle.connector_type;
  END IF;

  IF p_start_time < now() + interval '30 minutes' AND EXISTS (
    SELECT 1 FROM public.charging_sessions s
    WHERE s.charger_id = v_charger.id AND s.status = 'active'
  ) THEN
    RAISE EXCEPTION '% is currently Occupied. Choose a later time slot.', v_charger.port_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reservations r
    WHERE r.id <> v_existing.id
      AND r.charger_id = v_existing.charger_id
      AND r.status IN ('reserved', 'active')
      AND tstzrange(r.start_time, r.end_time, '[)') && tstzrange(p_start_time, v_new_end, '[)')
  ) THEN
    RAISE EXCEPTION 'The requested new time slot overlaps another reservation on this charger.';
  END IF;

  v_rate := COALESCE(NULLIF(v_charger.price_per_kwh, 0), NULLIF(v_station.price_per_kwh, 0), v_existing.price_per_kwh_snapshot, 0.40);
  v_est_kwh := LEAST((v_charger.max_power_kw * 0.45 * p_duration_minutes) / 60.0, v_vehicle.battery_capacity_kwh);
  v_est_cost := round((v_est_kwh * v_rate)::numeric, 2);

  UPDATE public.reservations
  SET
    start_time = p_start_time,
    end_time = v_new_end,
    duration_minutes = p_duration_minutes,
    vehicle_id = v_vehicle.id,
    price_per_kwh_snapshot = v_rate,
    estimated_cost = v_est_cost,
    pre_authorized_amount = v_est_cost
  WHERE id = v_existing.id
  RETURNING * INTO v_updated;

  PERFORM public.reconcile_expired_reservations_internal();

  RETURN v_updated;
END;
$$;

-- 6.4 Cancel Reservation RPC (UC10 — ownership, pre-start check, simulated voiding & hold release)
CREATE OR REPLACE FUNCTION public.cancel_reservation(
  p_reservation_id uuid,
  p_simulate_void_failure boolean DEFAULT false
)
RETURNS public.reservations
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_target public.reservations%ROWTYPE;
  v_updated public.reservations;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required.';
  END IF;

  SELECT * INTO v_target
  FROM public.reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.';
  END IF;

  IF v_target.user_id <> v_uid AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Forbidden: You may only cancel your own reservations.';
  END IF;

  IF v_target.status <> 'reserved' THEN
    RAISE EXCEPTION 'Only reservations with status Reserved can be cancelled (current status: %).', v_target.status;
  END IF;

  IF now() >= v_target.start_time THEN
    RAISE EXCEPTION 'Cancellation is only permitted before the scheduled reservation start time.';
  END IF;

  UPDATE public.reservations
  SET
    status = 'cancelled',
    pre_auth_status = CASE
      WHEN p_simulate_void_failure THEN 'void_pending_review'::public.pre_auth_status
      ELSE 'voided'::public.pre_auth_status
    END
  WHERE id = v_target.id
  RETURNING * INTO v_updated;

  PERFORM public.reconcile_expired_reservations_internal();

  RETURN v_updated;
END;
$$;

-- 6.5 Check In & Start Session RPC (UC11 — enforces [-15m, +10m] window, IoT handshake & ownership)
CREATE OR REPLACE FUNCTION public.check_in_and_start_session(
  p_reservation_id uuid,
  p_simulate_iot_fault boolean DEFAULT false
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_res public.reservations%ROWTYPE;
  v_station public.stations%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_rate numeric(6,2);
  v_initial_kw numeric(6,2);
  v_session public.charging_sessions;
  v_prev_source text := current_setting('app.change_source', true);
  v_prev_actor_id text := current_setting('app.actor_id', true);
  v_prev_actor_name text := current_setting('app.actor_name', true);
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required to check in.';
  END IF;

  SELECT * INTO v_res
  FROM public.reservations
  WHERE id = p_reservation_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Reservation not found.';
  END IF;

  IF v_res.user_id <> v_uid THEN
    RAISE EXCEPTION 'Forbidden: You may only check in to your own reservation.';
  END IF;

  IF v_res.status <> 'reserved' THEN
    RAISE EXCEPTION 'Cannot check in because reservation status is %.', v_res.status;
  END IF;

  -- Enforce check-in window: 15 minutes before to 10 minutes after start_time
  IF now() < v_res.start_time - interval '15 minutes' THEN
    RAISE EXCEPTION 'Too early to check in. Check-in window opens 15 minutes before start time (%).',
      to_char(v_res.start_time - interval '15 minutes', 'YYYY-MM-DD HH24:MI TZ');
  END IF;

  IF now() > v_res.start_time + interval '10 minutes' THEN
    RAISE EXCEPTION 'Check-in window expired (10 minutes past start time). Run reconciliation to release the slot.';
  END IF;

  SELECT * INTO v_charger
  FROM public.chargers
  WHERE id = v_res.charger_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Assigned charger port no longer exists.';
  END IF;

  SELECT * INTO v_station
  FROM public.stations
  WHERE id = v_res.station_id;

  IF p_simulate_iot_fault OR NOT v_charger.iot_online THEN
    RAISE EXCEPTION 'Simulated IoT handshake failed: charger controller did not respond.';
  END IF;

  IF v_charger.status = 'out_of_service' THEN
    RAISE EXCEPTION 'Charger % is currently Out of Service and cannot start a session.', v_charger.port_id;
  END IF;

  IF v_charger.has_blocking_fault THEN
    RAISE EXCEPTION 'Charger % has a blocking safety fault and cannot be used until cleared.', v_charger.port_id;
  END IF;

  IF v_charger.status = 'occupied' OR EXISTS (
    SELECT 1 FROM public.charging_sessions s WHERE s.charger_id = v_charger.id AND s.status = 'active'
  ) THEN
    RAISE EXCEPTION 'Charger % is already occupied by an active charging session.', v_charger.port_id;
  END IF;

  SELECT * INTO v_vehicle
  FROM public.vehicles
  WHERE id = v_res.vehicle_id AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Registered vehicle for this reservation was not found.';
  END IF;

  IF v_vehicle.connector_type <> v_charger.connector_type THEN
    RAISE EXCEPTION 'Connector mismatch: % requires %, but vehicle uses %.',
      v_charger.port_id, v_charger.connector_type, v_vehicle.connector_type;
  END IF;

  v_rate := COALESCE(v_res.price_per_kwh_snapshot, NULLIF(v_charger.price_per_kwh, 0), NULLIF(v_station.price_per_kwh, 0), 0.40);
  v_initial_kw := round((v_charger.max_power_kw * 0.65)::numeric, 1);

  UPDATE public.reservations
  SET status = 'active'
  WHERE id = v_res.id;

  PERFORM set_config('app.change_source', 'simulated_iot', true);
  PERFORM set_config('app.actor_id', 'simulated-iot-service', true);
  PERFORM set_config('app.actor_name', 'Simulated IoT Service', true);

  UPDATE public.chargers
  SET
    status = 'occupied',
    last_telemetry_at = now(),
    last_status_changed_at = now(),
    last_status_source = 'Simulated IoT Service'
  WHERE id = v_charger.id;

  PERFORM set_config('app.change_source', COALESCE(v_prev_source, ''), true);
  PERFORM set_config('app.actor_id', COALESCE(v_prev_actor_id, ''), true);
  PERFORM set_config('app.actor_name', COALESCE(v_prev_actor_name, ''), true);

  INSERT INTO public.charging_sessions (
    reservation_id,
    user_id,
    station_id,
    charger_id,
    vehicle_id,
    payment_method_id,
    station_name_snapshot,
    charger_port_id_snapshot,
    charger_bay_code_snapshot,
    price_per_kwh_snapshot,
    battery_capacity_kwh_snapshot,
    started_at,
    elapsed_seconds,
    energy_delivered_kwh,
    current_power_kw,
    peak_power_kw,
    starting_soc,
    current_soc,
    total_cost,
    payment_status,
    status,
    simulated_notice,
    is_demo_seed
  ) VALUES (
    v_res.id,
    v_uid,
    v_station.id,
    v_charger.id,
    v_vehicle.id,
    v_res.payment_method_id,
    v_station.name,
    v_charger.port_id,
    v_charger.bay_code,
    v_rate,
    v_vehicle.battery_capacity_kwh,
    now(),
    0,
    0,
    v_initial_kw,
    v_initial_kw,
    28,
    28,
    0,
    'pending',
    'active',
    'Live telemetry simulated via Simulated Charger IoT Sensor service.',
    false
  )
  RETURNING * INTO v_session;

  RETURN v_session;
END;
$$;

-- 6.6 Walk-Up Charging Session RPC
CREATE OR REPLACE FUNCTION public.start_walk_up_session(
  p_station_id uuid,
  p_charger_id uuid,
  p_vehicle_id uuid,
  p_payment_method_id uuid DEFAULT NULL,
  p_simulate_iot_fault boolean DEFAULT false
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_station public.stations%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_pm public.payment_methods%ROWTYPE;
  v_rate numeric(6,2);
  v_initial_kw numeric(6,2);
  v_session public.charging_sessions;
  v_prev_source text := current_setting('app.change_source', true);
  v_prev_actor_id text := current_setting('app.actor_id', true);
  v_prev_actor_name text := current_setting('app.actor_name', true);
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required to start charging.';
  END IF;

  PERFORM public.reconcile_expired_reservations_internal();

  SELECT * INTO v_charger
  FROM public.chargers
  WHERE id = p_charger_id
  FOR UPDATE;

  IF NOT FOUND OR v_charger.station_id <> p_station_id THEN
    RAISE EXCEPTION 'Station or charger port not found.';
  END IF;

  SELECT * INTO v_station
  FROM public.stations
  WHERE id = p_station_id;

  IF p_simulate_iot_fault OR NOT v_charger.iot_online THEN
    RAISE EXCEPTION 'Simulated IoT handshake failed: charger controller did not respond.';
  END IF;

  IF v_charger.status <> 'available' OR v_charger.has_blocking_fault THEN
    RAISE EXCEPTION 'Charger % is not available for walk-up charging (status: %).', v_charger.port_id, v_charger.status;
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.reservations r
    WHERE r.charger_id = v_charger.id
      AND r.status IN ('reserved', 'active')
      AND r.start_time <= now() + interval '30 minutes'
      AND r.end_time >= now()
  ) THEN
    RAISE EXCEPTION 'Charger % has an imminent reservation and cannot start a walk-up session.', v_charger.port_id;
  END IF;

  SELECT * INTO v_vehicle
  FROM public.vehicles
  WHERE id = p_vehicle_id AND user_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'A registered vehicle belonging to your account is required.';
  END IF;

  IF v_vehicle.connector_type <> v_charger.connector_type THEN
    RAISE EXCEPTION 'Connector mismatch: % requires %, but selected vehicle uses %.',
      v_charger.port_id, v_charger.connector_type, v_vehicle.connector_type;
  END IF;

  IF p_payment_method_id IS NOT NULL THEN
    SELECT * INTO v_pm
    FROM public.payment_methods
    WHERE id = p_payment_method_id AND user_id = v_uid;
  ELSE
    SELECT * INTO v_pm
    FROM public.payment_methods
    WHERE user_id = v_uid
    ORDER BY is_default DESC, created_at DESC
    LIMIT 1;
  END IF;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'A saved simulated payment method is required to start a charging session.';
  END IF;

  v_rate := COALESCE(NULLIF(v_charger.price_per_kwh, 0), NULLIF(v_station.price_per_kwh, 0), 0.40);
  v_initial_kw := round((v_charger.max_power_kw * 0.65)::numeric, 1);

  PERFORM set_config('app.change_source', 'simulated_iot', true);
  PERFORM set_config('app.actor_id', 'simulated-iot-service', true);
  PERFORM set_config('app.actor_name', 'Simulated IoT Service', true);

  UPDATE public.chargers
  SET
    status = 'occupied',
    last_telemetry_at = now(),
    last_status_changed_at = now(),
    last_status_source = 'Simulated IoT Service'
  WHERE id = v_charger.id;

  PERFORM set_config('app.change_source', COALESCE(v_prev_source, ''), true);
  PERFORM set_config('app.actor_id', COALESCE(v_prev_actor_id, ''), true);
  PERFORM set_config('app.actor_name', COALESCE(v_prev_actor_name, ''), true);

  INSERT INTO public.charging_sessions (
    reservation_id,
    user_id,
    station_id,
    charger_id,
    vehicle_id,
    payment_method_id,
    station_name_snapshot,
    charger_port_id_snapshot,
    charger_bay_code_snapshot,
    price_per_kwh_snapshot,
    battery_capacity_kwh_snapshot,
    started_at,
    elapsed_seconds,
    energy_delivered_kwh,
    current_power_kw,
    peak_power_kw,
    starting_soc,
    current_soc,
    total_cost,
    payment_status,
    status,
    simulated_notice,
    is_demo_seed
  ) VALUES (
    NULL,
    v_uid,
    v_station.id,
    v_charger.id,
    v_vehicle.id,
    v_pm.id,
    v_station.name,
    v_charger.port_id,
    v_charger.bay_code,
    v_rate,
    v_vehicle.battery_capacity_kwh,
    now(),
    0,
    0,
    v_initial_kw,
    v_initial_kw,
    28,
    28,
    0,
    'pending',
    'active',
    'Walk-up telemetry simulated via Simulated Charger IoT Sensor service.',
    false
  )
  RETURNING * INTO v_session;

  RETURN v_session;
END;
$$;

-- 6.6b Deterministic Simulated IoT Telemetry Helper (Internal)
CREATE OR REPLACE FUNCTION public.compute_simulated_session_telemetry(
  p_max_power_kw numeric,
  p_battery_capacity_kwh numeric,
  p_starting_soc numeric,
  p_elapsed_seconds integer
)
RETURNS TABLE (
  energy_delivered_kwh numeric(8,4),
  current_power_kw numeric(6,2),
  peak_power_kw numeric(6,2),
  current_soc numeric(5,2)
)
LANGUAGE plpgsql
IMMUTABLE
SET search_path = public, pg_temp
AS $$
DECLARE
  v_max_kw numeric := GREATEST(3.2, COALESCE(NULLIF(p_max_power_kw, 0), 150));
  v_capacity numeric := GREATEST(1.0, COALESCE(NULLIF(p_battery_capacity_kwh, 0), 75));
  v_start_soc numeric := LEAST(100.0, GREATEST(0.0, COALESCE(p_starting_soc, 28)));
  v_total_sec integer := GREATEST(0, COALESCE(p_elapsed_seconds, 0));
  v_initial_kw numeric := round((v_max_kw * 0.65)::numeric, 1);
  v_energy numeric := 0;
  v_soc numeric := v_start_soc;
  v_current_kw numeric := v_initial_kw;
  v_peak_kw numeric := v_initial_kw;
  v_t integer := 0;
  v_step integer;
  v_ramp numeric;
  v_taper numeric;
  v_harmonic numeric;
  v_raw_kw numeric;
  v_step_kw numeric;
  v_delta_kwh numeric;
BEGIN
  WHILE v_t < v_total_sec LOOP
    IF v_soc >= 100 THEN
      v_current_kw := 0;
      EXIT;
    END IF;

    v_step := CASE
      WHEN v_t < 7200 THEN 1
      ELSE LEAST(10, v_total_sec - v_t)
    END;
    v_t := v_t + v_step;

    v_ramp := CASE
      WHEN v_t < 5 THEN 0.65 + v_t * 0.07
      ELSE 1.0
    END;

    v_taper := CASE
      WHEN v_soc >= 90 THEN 0.30
      WHEN v_soc >= 80 THEN 0.55
      WHEN v_soc >= 65 THEN 0.85
      ELSE 0.96
    END;

    v_harmonic := sin((v_t::double precision) * 0.35) * ((v_max_kw::double precision) * 0.015);
    v_raw_kw := GREATEST(3.2, LEAST(v_max_kw, v_max_kw * v_ramp * v_taper + v_harmonic));
    v_step_kw := round(v_raw_kw::numeric, 1);
    v_delta_kwh := round((v_step_kw * (v_step::numeric / 3600.0))::numeric, 4);
    v_energy := round((v_energy + v_delta_kwh)::numeric, 4);
    v_soc := LEAST(100.00, round((v_start_soc + (v_energy / v_capacity) * 100.0)::numeric, 2));
    v_peak_kw := GREATEST(v_peak_kw, v_step_kw);
    v_current_kw := CASE WHEN v_soc >= 100 THEN 0 ELSE v_step_kw END;
  END LOOP;

  energy_delivered_kwh := round(v_energy::numeric, 4);
  current_power_kw := round(v_current_kw::numeric, 2);
  peak_power_kw := round(v_peak_kw::numeric, 2);
  current_soc := LEAST(100.00, round(v_soc::numeric, 2));
  RETURN NEXT;
END;
$$;

-- 6.6c Authenticated Active Session Telemetry Sync RPC
CREATE OR REPLACE FUNCTION public.sync_active_session_telemetry(
  p_session_id uuid
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.charging_sessions%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_elapsed_sec integer;
  v_max_power_kw numeric(6,2);
  v_capacity_kwh numeric(6,2);
  v_rate numeric(6,2);
  v_sim record;
  v_energy_kwh numeric(8,4);
  v_peak_kw numeric(6,2);
  v_current_soc numeric(5,2);
  v_current_kw numeric(6,2);
  v_total_cost numeric(8,2);
  v_updated public.charging_sessions;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required.';
  END IF;

  SELECT * INTO v_session
  FROM public.charging_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Charging session not found.';
  END IF;

  IF v_session.user_id <> v_uid AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Forbidden: You may only synchronize your own charging session.';
  END IF;

  IF v_session.status <> 'active' OR v_session.ended_at IS NOT NULL THEN
    RETURN v_session;
  END IF;

  IF v_session.manual_telemetry_override THEN
    RETURN v_session;
  END IF;

  IF v_session.charger_id IS NOT NULL THEN
    SELECT * INTO v_charger FROM public.chargers WHERE id = v_session.charger_id;
  END IF;
  IF v_session.station_id IS NOT NULL THEN
    SELECT * INTO v_station FROM public.stations WHERE id = v_session.station_id;
  END IF;
  IF v_session.vehicle_id IS NOT NULL THEN
    SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_session.vehicle_id;
  END IF;

  v_elapsed_sec := GREATEST(
    v_session.elapsed_seconds,
    floor(EXTRACT(EPOCH FROM (now() - v_session.started_at)))::integer,
    0
  );
  v_max_power_kw := COALESCE(NULLIF(v_charger.max_power_kw, 0), 150);
  v_capacity_kwh := COALESCE(
    NULLIF(v_session.battery_capacity_kwh_snapshot, 0),
    NULLIF(v_vehicle.battery_capacity_kwh, 0),
    75
  );
  v_rate := COALESCE(
    v_session.price_per_kwh_snapshot,
    NULLIF(v_charger.price_per_kwh, 0),
    NULLIF(v_station.price_per_kwh, 0),
    0.40
  );

  SELECT * INTO v_sim
  FROM public.compute_simulated_session_telemetry(
    v_max_power_kw,
    v_capacity_kwh,
    v_session.starting_soc,
    v_elapsed_sec
  );

  v_energy_kwh := GREATEST(COALESCE(v_session.energy_delivered_kwh, 0), v_sim.energy_delivered_kwh);
  v_peak_kw := GREATEST(
    COALESCE(v_session.peak_power_kw, 0),
    COALESCE(v_session.current_power_kw, 0),
    v_sim.peak_power_kw
  );
  v_current_soc := LEAST(
    100.00,
    round((v_session.starting_soc + (v_energy_kwh / v_capacity_kwh) * 100.0)::numeric, 2)
  );
  v_current_kw := CASE
    WHEN v_current_soc >= 100 THEN 0
    ELSE v_sim.current_power_kw
  END;
  v_total_cost := round((v_energy_kwh * v_rate)::numeric, 2);

  UPDATE public.charging_sessions
  SET
    elapsed_seconds = v_elapsed_sec,
    energy_delivered_kwh = v_energy_kwh,
    current_power_kw = v_current_kw,
    peak_power_kw = v_peak_kw,
    current_soc = v_current_soc,
    total_cost = v_total_cost,
    battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh)
  WHERE id = v_session.id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

-- 6.7 Server-Side / Simulated IoT Telemetry Metering (Admin or Service Role only)
CREATE OR REPLACE FUNCTION public.record_simulated_iot_telemetry(
  p_session_id uuid,
  p_energy_delivered_kwh numeric,
  p_current_power_kw numeric DEFAULT 0,
  p_current_soc numeric DEFAULT 50
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session public.charging_sessions%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_capacity_kwh numeric(6,2);
  v_rate numeric(6,2);
  v_new_cost numeric(8,2);
  v_next_soc numeric(5,2);
  v_updated public.charging_sessions;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Forbidden: Drivers cannot manually inject IoT energy telemetry.';
  END IF;

  SELECT * INTO v_session
  FROM public.charging_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Charging session not found.';
  END IF;

  IF v_session.status <> 'active' THEN
    RAISE EXCEPTION 'Telemetry can only update active charging sessions.';
  END IF;

  IF p_energy_delivered_kwh IS NOT NULL AND p_energy_delivered_kwh < 0 THEN
    RAISE EXCEPTION 'Energy delivered cannot be negative.';
  END IF;

  IF v_session.vehicle_id IS NOT NULL THEN
    SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_session.vehicle_id;
  END IF;

  v_capacity_kwh := COALESCE(
    NULLIF(v_session.battery_capacity_kwh_snapshot, 0),
    NULLIF(v_vehicle.battery_capacity_kwh, 0)
  );

  v_rate := COALESCE(v_session.price_per_kwh_snapshot, 0.40);
  v_new_cost := CASE
    WHEN p_energy_delivered_kwh IS NULL THEN 0
    ELSE round((p_energy_delivered_kwh * v_rate)::numeric, 2)
  END;

  v_next_soc := CASE
    WHEN p_energy_delivered_kwh IS NOT NULL AND v_capacity_kwh IS NOT NULL AND v_capacity_kwh > 0 THEN
      LEAST(100.00, round((v_session.starting_soc + (p_energy_delivered_kwh / v_capacity_kwh) * 100.0)::numeric, 2))
    ELSE
      LEAST(100, GREATEST(v_session.starting_soc, COALESCE(p_current_soc, v_session.current_soc)))
  END;

  UPDATE public.charging_sessions
  SET
    elapsed_seconds = GREATEST(0, floor(EXTRACT(EPOCH FROM (now() - started_at)))::integer),
    energy_delivered_kwh = CASE WHEN p_energy_delivered_kwh IS NULL THEN NULL ELSE round(p_energy_delivered_kwh::numeric, 4) END,
    current_power_kw = GREATEST(0, COALESCE(p_current_power_kw, 0)),
    peak_power_kw = GREATEST(peak_power_kw, COALESCE(p_current_power_kw, 0)),
    current_soc = v_next_soc,
    total_cost = v_new_cost,
    battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh),
    manual_telemetry_override = true
  WHERE id = v_session.id
  RETURNING * INTO v_updated;

  RETURN v_updated;
END;
$$;

-- 6.8 End Charging Session & Settle Simulated Payment RPC (UC12, UC27 — server-calculated cost)
CREATE OR REPLACE FUNCTION public.end_charging_session_and_settle(
  p_session_id uuid,
  p_gateway_behavior text DEFAULT 'approve',
  p_simulate_missing_energy boolean DEFAULT false
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_session public.charging_sessions%ROWTYPE;
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_pm public.payment_methods%ROWTYPE;
  v_actor_name text;
  v_ended_at timestamptz;
  v_elapsed_sec integer;
  v_max_power_kw numeric(6,2);
  v_capacity_kwh numeric(6,2);
  v_rate numeric(6,2);
  v_sim record;
  v_energy_kwh numeric(8,4);
  v_peak_kw numeric(6,2);
  v_final_soc numeric(5,2);
  v_total_cost numeric(8,2);
  v_pay_ref text;
  v_token_label text;
  v_updated public.charging_sessions;
BEGIN
  IF v_uid IS NULL OR NOT public.is_active_user() THEN
    RAISE EXCEPTION 'Authentication with an active account is required.';
  END IF;

  IF p_gateway_behavior NOT IN ('approve', 'decline', 'timeout') THEN
    RAISE EXCEPTION 'Invalid simulated payment gateway behavior.';
  END IF;

  SELECT * INTO v_session
  FROM public.charging_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Charging session not found.';
  END IF;

  IF v_session.user_id <> v_uid AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Forbidden: You may only end or settle your own charging session.';
  END IF;

  IF v_session.payment_status = 'paid' OR v_session.status = 'completed' THEN
    RAISE EXCEPTION 'Payment for this session has already been settled.';
  END IF;

  IF v_session.status = 'flagged_missing_energy' OR v_session.payment_status = 'flagged_review' THEN
    RAISE EXCEPTION 'Session is flagged for missing meter telemetry and requires System Admin audit resolution.';
  END IF;

  IF v_session.charger_id IS NOT NULL THEN
    SELECT * INTO v_charger FROM public.chargers WHERE id = v_session.charger_id FOR UPDATE;
  END IF;
  IF v_session.station_id IS NOT NULL THEN
    SELECT * INTO v_station FROM public.stations WHERE id = v_session.station_id;
  END IF;
  IF v_session.vehicle_id IS NOT NULL THEN
    SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_session.vehicle_id;
  END IF;

  v_capacity_kwh := COALESCE(
    NULLIF(v_session.battery_capacity_kwh_snapshot, 0),
    NULLIF(v_vehicle.battery_capacity_kwh, 0),
    75
  );
  v_max_power_kw := COALESCE(NULLIF(v_charger.max_power_kw, 0), 150);

  v_ended_at := COALESCE(v_session.ended_at, now());
  v_elapsed_sec := GREATEST(v_session.elapsed_seconds, floor(EXTRACT(EPOCH FROM (v_ended_at - v_session.started_at)))::integer, 0);

  -- Handle missing meter energy reading (flags session & blocks charger for admin audit)
  IF p_simulate_missing_energy OR v_session.energy_delivered_kwh IS NULL THEN
    SELECT full_name INTO v_actor_name FROM public.profiles WHERE id = v_uid;

    UPDATE public.charging_sessions
    SET
      ended_at = v_ended_at,
      elapsed_seconds = v_elapsed_sec,
      current_power_kw = 0,
      peak_power_kw = GREATEST(COALESCE(peak_power_kw, 0), COALESCE(current_power_kw, 0)),
      energy_delivered_kwh = NULL,
      total_cost = 0,
      battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh),
      payment_status = 'flagged_review',
      payment_error = 'Missing energy reading from charger meter. Session flagged for Admin review.',
      status = 'flagged_missing_energy',
      simulated_notice = 'Missing telemetry prevented automated billing; flagged for administrator audit.'
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    INSERT INTO public.charger_flags (
      charger_id,
      station_id,
      station_name_snapshot,
      charger_port_id_snapshot,
      charger_bay_code_snapshot,
      reported_by_user_id,
      reported_by_name,
      reason,
      maintenance_note,
      is_blocking_fault,
      resolved,
      is_demo_seed
    ) VALUES (
      v_session.charger_id,
      v_session.station_id,
      COALESCE(v_station.name, v_session.station_name_snapshot),
      COALESCE(v_charger.port_id, v_session.charger_port_id_snapshot),
      COALESCE(v_charger.bay_code, v_session.charger_bay_code_snapshot),
      v_uid,
      COALESCE(v_actor_name, 'System Telemetry Check'),
      'Missing energy data on session ' || v_session.id::text || '; billing paused for admin review.',
      'Verify meter log before manual settlement.',
      true,
      false,
      false
    );

    IF v_session.reservation_id IS NOT NULL THEN
      UPDATE public.reservations
      SET status = 'completed'
      WHERE id = v_session.reservation_id AND status = 'active';
    END IF;

    PERFORM public.reconcile_expired_reservations_internal();
    RETURN v_updated;
  END IF;

  -- Server-derived energy, peak power, SOC & cost calculation (energy-only, zero session fee)
  v_rate := COALESCE(
    v_session.price_per_kwh_snapshot,
    NULLIF(v_charger.price_per_kwh, 0),
    NULLIF(v_station.price_per_kwh, 0),
    0.40
  );

  IF v_session.manual_telemetry_override AND v_session.energy_delivered_kwh IS NOT NULL THEN
    v_energy_kwh := v_session.energy_delivered_kwh;
    v_peak_kw := GREATEST(COALESCE(v_session.peak_power_kw, 0), COALESCE(v_session.current_power_kw, 0));
  ELSIF v_session.ended_at IS NOT NULL AND v_session.energy_delivered_kwh IS NOT NULL THEN
    -- Retry payment on an already-stopped session preserves finalized meter energy & peak power without continuing billing
    v_energy_kwh := v_session.energy_delivered_kwh;
    v_peak_kw := GREATEST(COALESCE(v_session.peak_power_kw, 0), COALESCE(v_session.current_power_kw, 0));
  ELSE
    SELECT * INTO v_sim
    FROM public.compute_simulated_session_telemetry(
      v_max_power_kw,
      v_capacity_kwh,
      v_session.starting_soc,
      v_elapsed_sec
    );
    v_energy_kwh := GREATEST(COALESCE(v_session.energy_delivered_kwh, 0), v_sim.energy_delivered_kwh);
    v_peak_kw := GREATEST(
      COALESCE(v_session.peak_power_kw, 0),
      COALESCE(v_session.current_power_kw, 0),
      v_sim.peak_power_kw
    );
  END IF;

  v_final_soc := LEAST(
    100.00,
    round((v_session.starting_soc + (v_energy_kwh / v_capacity_kwh) * 100.0)::numeric, 2)
  );
  v_total_cost := round((v_energy_kwh * v_rate)::numeric, 2);

  IF v_session.payment_method_id IS NOT NULL THEN
    SELECT * INTO v_pm FROM public.payment_methods WHERE id = v_session.payment_method_id;
  END IF;
  IF NOT FOUND THEN
    SELECT * INTO v_pm
    FROM public.payment_methods
    WHERE user_id = v_session.user_id
    ORDER BY is_default DESC, created_at DESC
    LIMIT 1;
  END IF;

  v_token_label := CASE
    WHEN v_pm.id IS NOT NULL THEN v_pm.brand || ' •••• ' || v_pm.last4
    ELSE 'Account Default Token (Simulated)'
  END;

  IF p_gateway_behavior = 'decline' OR (v_pm.id IS NOT NULL AND v_pm.last4 = '0000') THEN
    UPDATE public.charging_sessions
    SET
      ended_at = v_ended_at,
      elapsed_seconds = v_elapsed_sec,
      current_power_kw = 0,
      peak_power_kw = v_peak_kw,
      current_soc = v_final_soc,
      energy_delivered_kwh = v_energy_kwh,
      price_per_kwh_snapshot = v_rate,
      battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh),
      total_cost = v_total_cost,
      payment_status = 'failed',
      payment_error = 'Simulated payment capture declined for ' || v_token_label || '. Retry payment to settle session.',
      simulated_notice = 'Simulated payment capture declined for ' || v_token_label || '. Retry payment to settle session.'
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    RETURN v_updated;
  END IF;

  IF p_gateway_behavior = 'timeout' THEN
    UPDATE public.charging_sessions
    SET
      ended_at = v_ended_at,
      elapsed_seconds = v_elapsed_sec,
      current_power_kw = 0,
      peak_power_kw = v_peak_kw,
      current_soc = v_final_soc,
      energy_delivered_kwh = v_energy_kwh,
      price_per_kwh_snapshot = v_rate,
      battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh),
      total_cost = v_total_cost,
      payment_status = 'failed',
      payment_error = 'Simulated Payment Gateway timed out while settling final charge. Retry payment.',
      simulated_notice = 'Simulated Payment Gateway timed out while settling final charge. Retry payment.'
    WHERE id = v_session.id
    RETURNING * INTO v_updated;

    RETURN v_updated;
  END IF;

  v_pay_ref := COALESCE(
    v_session.payment_reference,
    'SIM-PAY-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
  );

  UPDATE public.charging_sessions
  SET
    ended_at = v_ended_at,
    elapsed_seconds = v_elapsed_sec,
    current_power_kw = 0,
    peak_power_kw = v_peak_kw,
    current_soc = v_final_soc,
    energy_delivered_kwh = v_energy_kwh,
    price_per_kwh_snapshot = v_rate,
    battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh),
    total_cost = v_total_cost,
    payment_reference = v_pay_ref,
    payment_status = 'paid',
    payment_error = NULL,
    status = 'completed',
    simulated_notice = 'Settled $' || to_char(v_total_cost, 'FM999990.00') || ' via Simulated Payment Gateway (' || v_token_label || ').'
  WHERE id = v_session.id
  RETURNING * INTO v_updated;

  IF v_session.reservation_id IS NOT NULL THEN
    UPDATE public.reservations
    SET
      status = 'completed',
      pre_auth_status = 'captured'
    WHERE id = v_session.reservation_id;
  END IF;

  PERFORM public.reconcile_expired_reservations_internal();

  RETURN v_updated;
END;
$$;

-- 6.9 Retry Failed Session Payment Settlement RPC
CREATE OR REPLACE FUNCTION public.retry_session_payment(
  p_session_id uuid,
  p_gateway_behavior text DEFAULT 'approve'
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
BEGIN
  RETURN public.end_charging_session_and_settle(p_session_id, p_gateway_behavior, false);
END;
$$;

-- 6.10 Admin Manual Settlement for `flagged_missing_energy` Sessions
CREATE OR REPLACE FUNCTION public.admin_resolve_flagged_session(
  p_session_id uuid,
  p_verified_energy_kwh numeric,
  p_note text DEFAULT 'Manually verified meter reading and settled by System Admin.'
)
RETURNS public.charging_sessions
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, auth, pg_temp
AS $$
DECLARE
  v_session public.charging_sessions%ROWTYPE;
  v_vehicle public.vehicles%ROWTYPE;
  v_capacity_kwh numeric(6,2);
  v_rate numeric(6,2);
  v_verified_kwh numeric(8,4);
  v_final_soc numeric(5,2);
  v_total_cost numeric(8,2);
  v_pay_ref text;
  v_updated public.charging_sessions;
BEGIN
  IF auth.uid() IS NOT NULL AND NOT public.is_active_admin() THEN
    RAISE EXCEPTION 'Forbidden: Only active System Administrators can settle flagged missing-energy sessions.';
  END IF;

  IF p_verified_energy_kwh IS NULL OR p_verified_energy_kwh < 0 THEN
    RAISE EXCEPTION 'Verified energy reading must be 0 kWh or greater.';
  END IF;

  SELECT * INTO v_session
  FROM public.charging_sessions
  WHERE id = p_session_id
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Charging session not found.';
  END IF;

  IF v_session.status <> 'flagged_missing_energy' THEN
    RAISE EXCEPTION 'Session is not in flagged_missing_energy status.';
  END IF;

  IF v_session.vehicle_id IS NOT NULL THEN
    SELECT * INTO v_vehicle FROM public.vehicles WHERE id = v_session.vehicle_id;
  END IF;

  v_capacity_kwh := COALESCE(
    NULLIF(v_session.battery_capacity_kwh_snapshot, 0),
    NULLIF(v_vehicle.battery_capacity_kwh, 0),
    75
  );
  v_verified_kwh := round(p_verified_energy_kwh::numeric, 4);
  v_final_soc := LEAST(
    100.00,
    round((v_session.starting_soc + (v_verified_kwh / v_capacity_kwh) * 100.0)::numeric, 2)
  );
  v_rate := COALESCE(v_session.price_per_kwh_snapshot, 0.40);
  v_total_cost := round((v_verified_kwh * v_rate)::numeric, 2);
  v_pay_ref := COALESCE(
    v_session.payment_reference,
    'SIM-PAY-' || upper(substr(replace(gen_random_uuid()::text, '-', ''), 1, 8))
  );

  UPDATE public.charging_sessions
  SET
    energy_delivered_kwh = v_verified_kwh,
    current_soc = v_final_soc,
    battery_capacity_kwh_snapshot = COALESCE(battery_capacity_kwh_snapshot, v_capacity_kwh),
    total_cost = v_total_cost,
    payment_reference = v_pay_ref,
    payment_status = 'paid',
    payment_error = NULL,
    status = 'completed',
    simulated_notice = COALESCE(NULLIF(btrim(p_note), ''), 'Settled after admin meter audit.')
  WHERE id = v_session.id
  RETURNING * INTO v_updated;

  IF v_session.reservation_id IS NOT NULL THEN
    UPDATE public.reservations
    SET pre_auth_status = 'captured'
    WHERE id = v_session.reservation_id
      AND status = 'completed'
      AND pre_auth_status = 'authorized';
  END IF;

  RETURN v_updated;
END;
$$;

-- ----------------------------------------------------------------------------
-- 7. Row Level Security (RLS) Policies
-- ----------------------------------------------------------------------------

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.stations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chargers ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.vehicles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.payment_methods ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.reservations ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.charging_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.charger_flags ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.historical_records ENABLE ROW LEVEL SECURITY;

-- 7.1 profiles
DROP POLICY IF EXISTS profiles_select_own ON public.profiles;
CREATE POLICY profiles_select_own
  ON public.profiles FOR SELECT
  TO authenticated
  USING (id = auth.uid());

DROP POLICY IF EXISTS profiles_select_admin ON public.profiles;
CREATE POLICY profiles_select_admin
  ON public.profiles FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

DROP POLICY IF EXISTS profiles_update_own ON public.profiles;
CREATE POLICY profiles_update_own
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (id = auth.uid() AND status = 'active')
  WITH CHECK (id = auth.uid() AND status = 'active');

DROP POLICY IF EXISTS profiles_update_admin ON public.profiles;
CREATE POLICY profiles_update_admin
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- 7.2 stations (public locator read for anon; active users read when signed in; active admins write)
DROP POLICY IF EXISTS stations_select_public ON public.stations;
CREATE POLICY stations_select_public
  ON public.stations FOR SELECT
  TO anon
  USING (true);

DROP POLICY IF EXISTS stations_select_active_auth ON public.stations;
CREATE POLICY stations_select_active_auth
  ON public.stations FOR SELECT
  TO authenticated
  USING (public.is_active_user());

DROP POLICY IF EXISTS stations_insert_admin ON public.stations;
CREATE POLICY stations_insert_admin
  ON public.stations FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS stations_update_admin ON public.stations;
CREATE POLICY stations_update_admin
  ON public.stations FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS stations_delete_admin ON public.stations;
CREATE POLICY stations_delete_admin
  ON public.stations FOR DELETE
  TO authenticated
  USING (public.is_active_admin());

-- 7.3 chargers (public locator read for anon; active users read when signed in; active admins write)
DROP POLICY IF EXISTS chargers_select_public ON public.chargers;
CREATE POLICY chargers_select_public
  ON public.chargers FOR SELECT
  TO anon
  USING (true);

DROP POLICY IF EXISTS chargers_select_active_auth ON public.chargers;
CREATE POLICY chargers_select_active_auth
  ON public.chargers FOR SELECT
  TO authenticated
  USING (public.is_active_user());

DROP POLICY IF EXISTS chargers_insert_admin ON public.chargers;
CREATE POLICY chargers_insert_admin
  ON public.chargers FOR INSERT
  TO authenticated
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS chargers_update_admin ON public.chargers;
CREATE POLICY chargers_update_admin
  ON public.chargers FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

DROP POLICY IF EXISTS chargers_delete_admin ON public.chargers;
CREATE POLICY chargers_delete_admin
  ON public.chargers FOR DELETE
  TO authenticated
  USING (public.is_active_admin());

-- 7.4 vehicles (active owner full CRUD; active admin read-only)
DROP POLICY IF EXISTS vehicles_select_own_or_admin ON public.vehicles;
CREATE POLICY vehicles_select_own_or_admin
  ON public.vehicles FOR SELECT
  TO authenticated
  USING ((user_id = auth.uid() AND public.is_active_user()) OR public.is_active_admin());

DROP POLICY IF EXISTS vehicles_insert_own ON public.vehicles;
CREATE POLICY vehicles_insert_own
  ON public.vehicles FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_active_user());

DROP POLICY IF EXISTS vehicles_update_own ON public.vehicles;
CREATE POLICY vehicles_update_own
  ON public.vehicles FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid() AND public.is_active_user())
  WITH CHECK (user_id = auth.uid() AND public.is_active_user());

DROP POLICY IF EXISTS vehicles_delete_own ON public.vehicles;
CREATE POLICY vehicles_delete_own
  ON public.vehicles FOR DELETE
  TO authenticated
  USING (user_id = auth.uid() AND public.is_active_user());

-- 7.5 payment_methods (tokenized only; active owner full CRUD; strictly private from other drivers)
DROP POLICY IF EXISTS payment_methods_select_own ON public.payment_methods;
CREATE POLICY payment_methods_select_own
  ON public.payment_methods FOR SELECT
  TO authenticated
  USING (user_id = auth.uid() AND public.is_active_user());

DROP POLICY IF EXISTS payment_methods_insert_own ON public.payment_methods;
CREATE POLICY payment_methods_insert_own
  ON public.payment_methods FOR INSERT
  TO authenticated
  WITH CHECK (user_id = auth.uid() AND public.is_active_user());

DROP POLICY IF EXISTS payment_methods_update_own ON public.payment_methods;
CREATE POLICY payment_methods_update_own
  ON public.payment_methods FOR UPDATE
  TO authenticated
  USING (user_id = auth.uid() AND public.is_active_user())
  WITH CHECK (user_id = auth.uid() AND public.is_active_user());

DROP POLICY IF EXISTS payment_methods_delete_own ON public.payment_methods;
CREATE POLICY payment_methods_delete_own
  ON public.payment_methods FOR DELETE
  TO authenticated
  USING (user_id = auth.uid() AND public.is_active_user());

-- 7.6 reservations (SELECT only via Data API; all mutations occur via hardened RPCs)
DROP POLICY IF EXISTS reservations_select_own_or_admin ON public.reservations;
CREATE POLICY reservations_select_own_or_admin
  ON public.reservations FOR SELECT
  TO authenticated
  USING ((user_id = auth.uid() AND public.is_active_user()) OR public.is_active_admin());

DROP POLICY IF EXISTS reservations_insert_own ON public.reservations;
DROP POLICY IF EXISTS reservations_update_own_or_admin ON public.reservations;

-- 7.7 charging_sessions (SELECT only via Data API; all mutations occur via hardened RPCs)
DROP POLICY IF EXISTS charging_sessions_select_own_or_admin ON public.charging_sessions;
CREATE POLICY charging_sessions_select_own_or_admin
  ON public.charging_sessions FOR SELECT
  TO authenticated
  USING ((user_id = auth.uid() AND public.is_active_user()) OR public.is_active_admin());

DROP POLICY IF EXISTS charging_sessions_insert_own ON public.charging_sessions;
DROP POLICY IF EXISTS charging_sessions_update_own_or_admin ON public.charging_sessions;

-- 7.8 charger_flags (active drivers report & view own; active admins view & resolve all)
DROP POLICY IF EXISTS charger_flags_select_own_or_admin ON public.charger_flags;
CREATE POLICY charger_flags_select_own_or_admin
  ON public.charger_flags FOR SELECT
  TO authenticated
  USING ((reported_by_user_id = auth.uid() AND public.is_active_user()) OR public.is_active_admin());

DROP POLICY IF EXISTS charger_flags_insert_active_driver ON public.charger_flags;
CREATE POLICY charger_flags_insert_active_driver
  ON public.charger_flags FOR INSERT
  TO authenticated
  WITH CHECK (
    reported_by_user_id = auth.uid()
    AND public.is_active_user()
    AND resolved = false
    AND is_demo_seed = false
  );

DROP POLICY IF EXISTS charger_flags_update_admin ON public.charger_flags;
CREATE POLICY charger_flags_update_admin
  ON public.charger_flags FOR UPDATE
  TO authenticated
  USING (public.is_active_admin())
  WITH CHECK (public.is_active_admin());

-- 7.9 historical_records (read-only for active admins; written exclusively by triggers/RPCs/service_role)
DROP POLICY IF EXISTS historical_records_select_admin ON public.historical_records;
CREATE POLICY historical_records_select_admin
  ON public.historical_records FOR SELECT
  TO authenticated
  USING (public.is_active_admin());

-- ----------------------------------------------------------------------------
-- 8. Explicit Least-Privilege Data API & RPC Grants
-- ----------------------------------------------------------------------------
-- Assumes Supabase project has disabled automatic default table grants.
-- All `PUBLIC`, `anon`, and `authenticated` privileges are revoked first, then
-- explicitly granted per table and RPC function.

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO anon, authenticated, service_role;

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, anon, authenticated;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, anon, authenticated;

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM PUBLIC, anon, authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM PUBLIC, anon, authenticated;

-- Service role (server-side only; never expose in frontend code)
GRANT ALL ON ALL TABLES IN SCHEMA public TO service_role;
GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO service_role;
GRANT EXECUTE ON ALL FUNCTIONS IN SCHEMA public TO service_role;

-- Public (`anon`) role: read-only station & charger availability for locator preview
GRANT SELECT ON TABLE public.stations, public.chargers TO anon;

-- Authenticated role: least-privilege per table (mutations on reservations/sessions via RPCs only)
GRANT SELECT, UPDATE ON TABLE public.profiles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.stations TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.chargers TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.vehicles TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.payment_methods TO authenticated;
GRANT SELECT ON TABLE public.reservations TO authenticated;
GRANT SELECT ON TABLE public.charging_sessions TO authenticated;
GRANT SELECT, INSERT, UPDATE ON TABLE public.charger_flags TO authenticated;
GRANT SELECT ON TABLE public.historical_records TO authenticated;

-- Helper functions required by RLS policies
GRANT EXECUTE ON FUNCTION public.is_active_user() TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.is_active_admin() TO authenticated, service_role;

-- Transactional workflow RPCs exposed to authenticated users
GRANT EXECUTE ON FUNCTION public.create_reservation(uuid, uuid, uuid, uuid, timestamptz, integer, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.modify_reservation(uuid, timestamptz, integer, uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.cancel_reservation(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.check_in_and_start_session(uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_walk_up_session(uuid, uuid, uuid, uuid, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_charging_session_and_settle(uuid, text, boolean) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.retry_session_payment(uuid, text) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.sync_active_session_telemetry(uuid) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.reconcile_expired_reservations() TO authenticated, service_role;

-- Admin / IoT privileged RPCs (enforced internally via is_active_admin() or service_role)
REVOKE ALL ON FUNCTION public.compute_simulated_session_telemetry(numeric, numeric, numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_simulated_session_telemetry(numeric, numeric, numeric, integer) TO service_role;
GRANT EXECUTE ON FUNCTION public.record_simulated_iot_telemetry(uuid, numeric, numeric, numeric) TO authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.admin_resolve_flagged_session(uuid, numeric, text) TO authenticated, service_role;
