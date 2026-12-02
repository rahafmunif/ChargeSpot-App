-- ============================================================================
-- ChargeSpot V3 — Incremental Migration: Charging Telemetry Persistence Fix
-- ============================================================================
-- Fixes two telemetry persistence defects in Supabase connected mode without
-- modifying previously completed historical sessions or weakening RLS/grants:
--   1. Persists vehicle battery capacity snapshot and deterministic server-side
--      charging telemetry (`sync_active_session_telemetry`) so live telemetry,
--      page refreshes, final receipt, and booking history stay consistent.
--   2. Computes and persists `current_soc` via:
--        LEAST(100, starting_soc + (energy_delivered_kwh / battery_capacity_kwh) * 100)
--      and tracks `peak_power_kw` as the true maximum power reached across the
--      entire session (never average or final instantaneous power).
-- ============================================================================

-- 1. Non-destructive schema additions on public.charging_sessions
ALTER TABLE public.charging_sessions
  ADD COLUMN IF NOT EXISTS battery_capacity_kwh_snapshot numeric(6,2);

ALTER TABLE public.charging_sessions
  ADD COLUMN IF NOT EXISTS manual_telemetry_override boolean NOT NULL DEFAULT false;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1
    FROM pg_constraint
    WHERE conname = 'charging_sessions_battery_capacity_snapshot_chk'
      AND conrelid = 'public.charging_sessions'::regclass
  ) THEN
    ALTER TABLE public.charging_sessions
      ADD CONSTRAINT charging_sessions_battery_capacity_snapshot_chk
      CHECK (
        battery_capacity_kwh_snapshot IS NULL
        OR (battery_capacity_kwh_snapshot > 0 AND battery_capacity_kwh_snapshot <= 300)
      );
  END IF;
END
$$;

-- 2. Capture battery_capacity_kwh_snapshot on INSERT in guard trigger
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

-- 3. Deterministic server-side simulated IoT telemetry curve (mirrors src/services/simulatedIoT.ts)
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

-- 4. Update session creation RPCs to snapshot vehicle battery capacity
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
  v_charger public.chargers%ROWTYPE;
  v_station public.stations%ROWTYPE;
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

-- 5. Authenticated Active Telemetry Sync RPC (server-derived; preserves progress across reloads)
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

-- 6. Update record_simulated_iot_telemetry (Admin / Service Role meter override)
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

-- 7. Update end_charging_session_and_settle to persist final SOC & peak_power_kw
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
    -- Single authoritative server-side simulated telemetry curve from start_at to ended_at (no artificial minimum duration)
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

-- 8. Update admin_resolve_flagged_session to also compute consistent final SOC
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

-- 9. Explicit least-privilege RPC permissions
REVOKE ALL ON FUNCTION public.compute_simulated_session_telemetry(numeric, numeric, numeric, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.compute_simulated_session_telemetry(numeric, numeric, numeric, integer) TO service_role;

REVOKE ALL ON FUNCTION public.sync_active_session_telemetry(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.sync_active_session_telemetry(uuid) TO authenticated, service_role;
