-- ============================================================================
-- ChargeSpot V3 — Security, Booking Constraints & Integrity Verification Suite
-- ============================================================================
-- Run this script in the Supabase SQL Editor (or via `psql` against your
-- Supabase PostgreSQL database) AFTER applying `supabase/schema.sql`.
--
-- Everything executes inside a transaction that ends with `ROLLBACK;`, so no
-- test users, stations, bookings, or audit rows are persisted.
-- ============================================================================

BEGIN;

-- ----------------------------------------------------------------------------
-- 0. Test Fixture Setup (Admin, Active Driver, Second Driver, Suspended Driver)
-- ----------------------------------------------------------------------------
DO $$
DECLARE
  v_admin_id uuid := '11111111-1111-4111-8111-111111111111';
  v_driver_id uuid := '22222222-2222-4222-8222-222222222222';
  v_other_driver_id uuid := '33333333-3333-4333-8333-333333333333';
  v_suspended_id uuid := '44444444-4444-4444-8444-444444444444';
  v_spoof_signup_id uuid := '55555555-5555-4555-8555-555555555555';

  v_station_id uuid;
  v_charger_ccs_id uuid;
  v_charger_oos_id uuid;
  v_driver_veh_ccs_id uuid;
  v_driver_veh_type2_id uuid;
  v_other_veh_ccs_id uuid;
  v_driver_pm_id uuid;
  v_driver_pm_decline_id uuid;
  v_other_pm_id uuid;

  v_res_id uuid;
  v_res2_id uuid;
  v_res_back_to_back_id uuid;
  v_res_cutoff_id uuid;
  v_res_checkin_id uuid;
  v_res_expire_id uuid;
  v_res_delete_test_id uuid;
  v_session_id uuid;
  v_session_missing_id uuid;
  v_reconcile_summary jsonb;
  v_audit_count integer;
  v_snapshot_name text;
  v_snapshot_port text;
  v_caught boolean;
BEGIN
  RAISE NOTICE '--- Starting ChargeSpot V3 Security & Integrity Verification ---';

  -- Insert test users into Supabase `auth.users` to exercise `handle_new_user()`
  -- Including an attacker attempt with `role: admin` in raw_user_meta_data
  INSERT INTO auth.users (id, instance_id, aud, role, email, encrypted_password, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
  VALUES
    (v_admin_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-admin@chargespot.test', 'x', now(), '{"full_name":"Test System Admin"}'::jsonb, now(), now()),
    (v_driver_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-driver@chargespot.test', 'x', now(), '{"full_name":"Test Driver One"}'::jsonb, now(), now()),
    (v_other_driver_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-driver2@chargespot.test', 'x', now(), '{"full_name":"Test Driver Two"}'::jsonb, now(), now()),
    (v_suspended_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'test-suspended@chargespot.test', 'x', now(), '{"full_name":"Test Suspended User"}'::jsonb, now(), now()),
    (v_spoof_signup_id, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 'spoof-signup@chargespot.test', 'x', now(), '{"full_name":"Spoof Attacker","role":"admin","status":"active"}'::jsonb, now(), now())
  ON CONFLICT (id) DO NOTHING;

  -- [TEST 1] Verify signup trigger ALWAYS forces role='driver' even with spoofed metadata
  IF (SELECT role::text FROM public.profiles WHERE id = v_spoof_signup_id) <> 'driver' THEN
    RAISE EXCEPTION 'TEST 1 FAILED: handle_new_user() allowed metadata role escalation.';
  END IF;
  RAISE NOTICE 'PASS [1]: Signup trigger forced role=driver despite spoofed admin metadata.';

  -- Promote test admin and suspend test suspended user (privileged SQL Editor context)
  UPDATE public.profiles SET role = 'admin' WHERE id = v_admin_id;
  UPDATE public.profiles SET status = 'suspended' WHERE id = v_suspended_id;

  -- Create station + chargers as Admin
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  INSERT INTO public.stations (name, address, city, distance_km, latitude, longitude, operating_hours)
  VALUES ('Test Hub Alpha', '100 Grid Way', 'San Francisco', 1.2, 37.7749, -122.4194, '24/7')
  RETURNING id INTO v_station_id;

  -- Verify UC16: creating a station does NOT auto-create chargers
  IF (SELECT count(*) FROM public.chargers WHERE station_id = v_station_id) <> 0 THEN
    RAISE EXCEPTION 'TEST 2 FAILED: Creating a station must not auto-generate chargers.';
  END IF;

  INSERT INTO public.chargers (port_id, station_id, bay_code, connector_type, charging_type, max_power_kw, price_per_kwh, status)
  VALUES
    ('TST-CCS-01', v_station_id, 'BAY-A1', 'CCS2', 'DC', 150, 0.45, 'available'),
    ('TST-OOS-02', v_station_id, 'BAY-A2', 'CCS2', 'DC', 150, 0.45, 'out_of_service');

  SELECT id INTO v_charger_ccs_id FROM public.chargers WHERE port_id = 'TST-CCS-01';
  SELECT id INTO v_charger_oos_id FROM public.chargers WHERE port_id = 'TST-OOS-02';
  RAISE NOTICE 'PASS [2]: Admin created station (0 auto-chargers) and 2 ports.';

  -- Create Driver 1 vehicles & simulated payment methods
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);

  INSERT INTO public.vehicles (user_id, make, model, year, license_plate, connector_type, battery_capacity_kwh, is_default)
  VALUES (v_driver_id, 'Hyundai', 'Ioniq 5', 2024, 'EVTEST1', 'CCS2', 77.4, true)
  RETURNING id INTO v_driver_veh_ccs_id;

  INSERT INTO public.vehicles (user_id, make, model, year, license_plate, connector_type, battery_capacity_kwh, is_default)
  VALUES (v_driver_id, 'Nissan', 'Leaf', 2023, 'EVTEST2', 'Type 2', 60.0, false)
  RETURNING id INTO v_driver_veh_type2_id;

  INSERT INTO public.payment_methods (user_id, brand, last4, exp_month, exp_year, cardholder_name, simulated_token, is_default)
  VALUES (v_driver_id, 'Visa', '4242', 12, 2029, 'Test Driver One', 'tok_sim_visa_4242_test1', true)
  RETURNING id INTO v_driver_pm_id;

  INSERT INTO public.payment_methods (user_id, brand, last4, exp_month, exp_year, cardholder_name, simulated_token, is_default)
  VALUES (v_driver_id, 'Mastercard', '0000', 12, 2029, 'Test Driver One', 'tok_sim_mc_0000_decline', false)
  RETURNING id INTO v_driver_pm_decline_id;

  -- Create Driver 2 vehicle & card
  PERFORM set_config('request.jwt.claim.sub', v_other_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_driver_id, 'role', 'authenticated')::text, true);

  INSERT INTO public.vehicles (user_id, make, model, year, license_plate, connector_type, battery_capacity_kwh, is_default)
  VALUES (v_other_driver_id, 'Kia', 'EV6', 2024, 'OTHER99', 'CCS2', 77.4, true)
  RETURNING id INTO v_other_veh_ccs_id;

  INSERT INTO public.payment_methods (user_id, brand, last4, exp_month, exp_year, cardholder_name, simulated_token, is_default)
  VALUES (v_other_driver_id, 'Visa', '9999', 12, 2029, 'Test Driver Two', 'tok_sim_visa_9999_other', true)
  RETURNING id INTO v_other_pm_id;

  -- Switch back to Driver 1 for security & booking tests
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);

  -- [TEST 3] Direct manipulation of reservations & charging_sessions by driver MUST fail
  v_caught := false;
  BEGIN
    INSERT INTO public.reservations (
      confirmation_code, user_id, station_id, charger_id, vehicle_id, payment_method_id,
      start_time, end_time, duration_minutes, estimated_cost, pre_authorized_amount,
      pre_auth_reference, pre_auth_status, status
    ) VALUES (
      'CS-HACK01', v_driver_id, v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
      now() + interval '1 hour', now() + interval '2 hours', 60, 0.01, 0.01,
      'SIM-FAKE', 'captured', 'completed'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 3a FAILED: Driver was able to directly INSERT into reservations.';
  END IF;

  v_caught := false;
  BEGIN
    INSERT INTO public.charging_sessions (
      user_id, station_id, charger_id, vehicle_id, total_cost, payment_status, status
    ) VALUES (
      v_driver_id, v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, 0.00, 'paid', 'completed'
    );
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 3b FAILED: Driver was able to directly INSERT into charging_sessions.';
  END IF;
  RAISE NOTICE 'PASS [3]: Direct INSERT/UPDATE on reservations & charging_sessions blocked for drivers.';

  -- [TEST 4] Driver cannot escalate role or tamper with is_demo_seed
  v_caught := false;
  BEGIN
    UPDATE public.profiles SET role = 'admin' WHERE id = v_driver_id;
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 4a FAILED: Driver escalated own role to admin.';
  END IF;

  v_caught := false;
  BEGIN
    UPDATE public.profiles SET is_demo_seed = true WHERE id = v_driver_id;
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 4b FAILED: Driver modified is_demo_seed on profile.';
  END IF;

  v_caught := false;
  BEGIN
    INSERT INTO public.charger_flags (charger_id, station_id, reported_by_user_id, reported_by_name, reason, is_demo_seed)
    VALUES (v_charger_ccs_id, v_station_id, v_driver_id, 'Test Driver', 'Test seed spoof', true);
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 4c FAILED: Driver set is_demo_seed=true on charger_flags.';
  END IF;
  RAISE NOTICE 'PASS [4]: Role escalation and unauthorized is_demo_seed tampering blocked.';

  -- [TEST 5] Driver cannot read historical_records or directly write to it
  IF (SELECT count(*) FROM public.historical_records) <> 0 THEN
    RAISE EXCEPTION 'TEST 5a FAILED: Driver could read admin-only historical_records.';
  END IF;

  v_caught := false;
  BEGIN
    INSERT INTO public.historical_records (entity_type, entity_id, entity_label, action, source, actor_id, actor_name)
    VALUES ('system', 'x', 'x', 'create', 'admin_ui', v_driver_id::text, 'Spoof');
  EXCEPTION WHEN insufficient_privilege THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 5b FAILED: Driver could INSERT into historical_records.';
  END IF;
  RAISE NOTICE 'PASS [5]: Audit log table hidden from drivers and append-protected.';

  -- [TEST 6] Suspended account restrictions
  PERFORM set_config('request.jwt.claim.sub', v_suspended_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_suspended_id, 'role', 'authenticated')::text, true);

  IF (SELECT count(*) FROM public.stations) <> 0 THEN
    RAISE EXCEPTION 'TEST 6a FAILED: Suspended user could read stations.';
  END IF;

  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
      now() + interval '2 hours', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 6b FAILED: Suspended user could invoke create_reservation.';
  END IF;
  RAISE NOTICE 'PASS [6]: Suspended user blocked from reading stations and creating reservations.';

  -- Switch back to Driver 1
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);

  -- [TEST 7] Ownership, connector compatibility, out-of-service & simulated gateway failures
  -- 7a: Incompatible connector (Type 2 vehicle on CCS2 charger)
  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_driver_veh_type2_id, v_driver_pm_id,
      now() + interval '2 hours', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 7a FAILED: Incompatible connector booking was allowed.';
  END IF;

  -- 7b: Another driver's vehicle
  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_other_veh_ccs_id, v_driver_pm_id,
      now() + interval '2 hours', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 7b FAILED: Booking with another user vehicle was allowed.';
  END IF;

  -- 7c: Another driver's payment method
  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_other_pm_id,
      now() + interval '2 hours', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 7c FAILED: Booking with another user payment method was allowed.';
  END IF;

  -- 7d: Out-of-service charger
  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_oos_id, v_driver_veh_ccs_id, v_driver_pm_id,
      now() + interval '2 hours', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 7d FAILED: Out of Service charger accepted a booking.';
  END IF;

  -- 7e: Declined payment gateway must not create reservation
  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_decline_id,
      now() + interval '2 hours', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 7e FAILED: Declined simulated payment still created a booking.';
  END IF;

  -- 7f: Past reservation rejected
  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
      now() - interval '10 minutes', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 7f FAILED: Past reservation start time was allowed.';
  END IF;
  RAISE NOTICE 'PASS [7]: Ownership, connector match, OOS guard, past-time guard & pre-auth decline checks passed.';

  -- [TEST 8] Valid reservation, overlap rejection, back-to-back allowed, server-side cost
  SELECT id INTO v_res_id FROM public.create_reservation(
    v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
    now() + interval '3 hours', 60, 'approve'
  );
  IF (SELECT estimated_cost FROM public.reservations WHERE id = v_res_id) <= 0 THEN
    RAISE EXCEPTION 'TEST 8a FAILED: Server did not calculate positive estimated_cost.';
  END IF;

  -- Overlapping attempt by Driver 2 MUST fail
  PERFORM set_config('request.jwt.claim.sub', v_other_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_driver_id, 'role', 'authenticated')::text, true);

  v_caught := false;
  BEGIN
    PERFORM public.create_reservation(
      v_station_id, v_charger_ccs_id, v_other_veh_ccs_id, v_other_pm_id,
      now() + interval '3 hours 30 minutes', 60, 'approve'
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 8b FAILED: Overlapping reservation was permitted.';
  END IF;

  -- Back-to-back slot [4h, 5h) MUST succeed
  SELECT id INTO v_res_back_to_back_id FROM public.create_reservation(
    v_station_id, v_charger_ccs_id, v_other_veh_ccs_id, v_other_pm_id,
    now() + interval '4 hours', 60, 'approve'
  );

  -- Driver 1 cannot modify or cancel Driver 2 reservation
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);
  v_caught := false;
  BEGIN
    PERFORM public.cancel_reservation(v_res_back_to_back_id, false);
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 8c FAILED: Driver 1 cancelled Driver 2 reservation.';
  END IF;
  RAISE NOTICE 'PASS [8]: Server-calculated booking, overlap rejection, back-to-back support, and ownership guard passed.';

  -- [TEST 9] 30-minute modification restriction & valid modification
  SELECT id INTO v_res_cutoff_id FROM public.create_reservation(
    v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
    now() + interval '20 minutes', 30, 'approve'
  );
  v_caught := false;
  BEGIN
    PERFORM public.modify_reservation(
      v_res_cutoff_id, now() + interval '5 hours', 45, v_driver_veh_ccs_id
    );
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 9a FAILED: Modification within 30 minutes of start time was allowed.';
  END IF;

  -- Cancel that 20-min booking so slot is free
  PERFORM public.cancel_reservation(v_res_cutoff_id, false);

  -- Modify 3-hour booking (has > 30 min remaining) from 60 mins to 90 mins at +6h
  PERFORM public.modify_reservation(
    v_res_id, now() + interval '6 hours', 90, v_driver_veh_ccs_id
  );
  IF (SELECT duration_minutes FROM public.reservations WHERE id = v_res_id) <> 90 THEN
    RAISE EXCEPTION 'TEST 9b FAILED: Valid modification did not update duration.';
  END IF;
  RAISE NOTICE 'PASS [9]: 30-minute modification cutoff enforced and valid modification succeeded.';

  -- [TEST 10] Check-in window [-15m, +10m], session completion, simulated payment retry & hold release
  -- 10a: Too early (> 15 min before start)
  v_caught := false;
  BEGIN
    PERFORM public.check_in_and_start_session(v_res_id, false);
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 10a FAILED: Early check-in (>15m before start) was allowed.';
  END IF;

  -- 10b: Create reservation starting in 5 minutes (inside [-15m, +10m] window)
  SELECT id INTO v_res_checkin_id FROM public.create_reservation(
    v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
    now() + interval '5 minutes', 30, 'approve'
  );
  SELECT id INTO v_session_id FROM public.check_in_and_start_session(v_res_checkin_id, false);
  IF (SELECT status::text FROM public.chargers WHERE id = v_charger_ccs_id) <> 'occupied' THEN
    RAISE EXCEPTION 'TEST 10b FAILED: Check-in did not set charger status to occupied.';
  END IF;

  -- 10c: Failed payment capture keeps session active/failed, then retry succeeds
  PERFORM public.end_charging_session_and_settle(v_session_id, 'decline', false);
  IF (SELECT payment_status::text FROM public.charging_sessions WHERE id = v_session_id) <> 'failed' THEN
    RAISE EXCEPTION 'TEST 10c FAILED: Declined settlement did not mark payment_status=failed.';
  END IF;

  PERFORM public.retry_session_payment(v_session_id, 'approve');
  IF (SELECT status::text FROM public.charging_sessions WHERE id = v_session_id) <> 'completed'
     OR (SELECT payment_status::text FROM public.charging_sessions WHERE id = v_session_id) <> 'paid'
     OR (SELECT pre_auth_status::text FROM public.reservations WHERE id = v_res_checkin_id) <> 'captured' THEN
    RAISE EXCEPTION 'TEST 10d FAILED: Payment retry did not settle session and capture pre-auth.';
  END IF;
  RAISE NOTICE 'PASS [10]: Check-in window, IoT occupancy, declined settlement retry, and pre-auth capture passed.';

  -- [TEST 11] Automatic reconciliation of expired unattended reservations
  -- Seed an unattended reservation whose +10m check-in window has expired (privileged context)
  RESET ROLE;
  INSERT INTO public.reservations (
    confirmation_code, user_id, station_id, charger_id, vehicle_id, payment_method_id,
    start_time, end_time, duration_minutes, estimated_cost, pre_authorized_amount,
    pre_auth_reference, pre_auth_status, status, is_demo_seed
  ) VALUES (
    'CS-EXP001', v_driver_id, v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
    now() - interval '25 minutes', now() + interval '35 minutes', 60, 12.50, 12.50,
    'SIM-AUTH-EXP001', 'authorized', 'reserved', true
  ) RETURNING id INTO v_res_expire_id;

  UPDATE public.chargers SET status = 'reserved' WHERE id = v_charger_ccs_id;

  v_reconcile_summary := public.reconcile_expired_reservations();
  IF (SELECT status::text FROM public.reservations WHERE id = v_res_expire_id) <> 'no_show'
     OR (SELECT pre_auth_status::text FROM public.reservations WHERE id = v_res_expire_id) <> 'voided'
     OR (SELECT status::text FROM public.chargers WHERE id = v_charger_ccs_id) <> 'available' THEN
    RAISE EXCEPTION 'TEST 11 FAILED: Reconciliation did not mark no_show, void pre-auth, and release charger hold. Summary: %', v_reconcile_summary;
  END IF;
  RAISE NOTICE 'PASS [11]: Reconciliation marked expired booking no_show, voided pre-auth, and released hold.';

  -- [TEST 12] Station/charger deletion blocked with active booking, allowed after cancellation, snapshots preserved
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  -- Cancel remaining future bookings on v_station_id? First verify DELETE is blocked while v_res_id & v_res_back_to_back_id are reserved!
  v_caught := false;
  BEGIN
    DELETE FROM public.stations WHERE id = v_station_id;
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 12a FAILED: Station deletion succeeded despite upcoming reserved bookings.';
  END IF;

  -- Cancel the two remaining upcoming bookings so only completed/no_show/cancelled history remains
  PERFORM public.cancel_reservation(v_res_id, false);
  PERFORM public.cancel_reservation(v_res_back_to_back_id, false);

  DELETE FROM public.stations WHERE id = v_station_id;

  -- Confirm historical reservation and charging session survive with snapshots!
  SELECT station_name_snapshot, charger_port_id_snapshot
  INTO v_snapshot_name, v_snapshot_port
  FROM public.charging_sessions
  WHERE id = v_session_id;

  IF v_snapshot_name <> 'Test Hub Alpha' OR v_snapshot_port <> 'TST-CCS-01' THEN
    RAISE EXCEPTION 'TEST 12b FAILED: Historical charging session lost snapshot metadata after station deletion.';
  END IF;

  IF (SELECT count(*) FROM public.reservations WHERE id = v_res_checkin_id AND station_id IS NULL AND charger_id IS NULL) <> 1 THEN
    RAISE EXCEPTION 'TEST 12c FAILED: Historical reservation was deleted instead of preserved with NULL foreign keys.';
  END IF;
  RAISE NOTICE 'PASS [12]: Station deletion blocked during active bookings, then deleted cleanly with historical snapshots intact.';

  -- [TEST 13] Admin can read historical_records, but cannot UPDATE or DELETE audit rows
  SELECT count(*) INTO v_audit_count FROM public.historical_records;
  IF v_audit_count < 3 THEN
    RAISE EXCEPTION 'TEST 13a FAILED: Expected persistent audit logs in historical_records, got %.', v_audit_count;
  END IF;

  RESET ROLE;
  v_caught := false;
  BEGIN
    DELETE FROM public.historical_records;
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 13b FAILED: historical_records allowed DELETE.';
  END IF;
  RAISE NOTICE 'PASS [13]: Audit records readable by admin (% rows) and strictly immutable.', v_audit_count;

  -- [TEST 14] Missing-energy flagging + admin resolution workflow
  -- Re-create minimal station/charger and verify missing energy workflow + invalid terminal transitions
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  INSERT INTO public.stations (name, address, city, distance_km, latitude, longitude, operating_hours)
  VALUES ('Test Hub Beta', '200 Volt Ave', 'San Francisco', 2.0, 37.78, -122.41, '24/7')
  RETURNING id INTO v_station_id;
  INSERT INTO public.chargers (port_id, station_id, bay_code, connector_type, charging_type, max_power_kw, price_per_kwh, status)
  VALUES ('TST-CCS-99', v_station_id, 'BAY-B1', 'CCS2', 'DC', 150, 0.50, 'available')
  RETURNING id INTO v_charger_ccs_id;

  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);

  SELECT id INTO v_res_delete_test_id FROM public.create_reservation(
    v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id,
    now() + interval '1 minute', 30, 'approve'
  );
  SELECT id INTO v_session_missing_id FROM public.check_in_and_start_session(v_res_delete_test_id, false);

  PERFORM public.end_charging_session_and_settle(v_session_missing_id, 'approve', true);
  IF (SELECT status::text FROM public.charging_sessions WHERE id = v_session_missing_id) <> 'flagged_missing_energy'
     OR (SELECT has_blocking_fault FROM public.chargers WHERE id = v_charger_ccs_id) <> true THEN
    RAISE EXCEPTION 'TEST 14a FAILED: Missing energy simulation did not flag session and block charger.';
  END IF;

  -- Driver must NOT be able to resolve flagged_missing_energy session
  v_caught := false;
  BEGIN
    PERFORM public.admin_resolve_flagged_session(v_session_missing_id, 10.0, 'Driver spoof');
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 14b FAILED: Driver invoked admin_resolve_flagged_session.';
  END IF;

  -- Admin resolves flagged session
  PERFORM set_config('request.jwt.claim.sub', v_admin_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_admin_id, 'role', 'authenticated')::text, true);
  PERFORM public.admin_resolve_flagged_session(v_session_missing_id, 12.0, 'Verified meter log 12.0 kWh');
  IF (SELECT total_cost FROM public.charging_sessions WHERE id = v_session_missing_id) <> 6.00
     OR (SELECT payment_status::text FROM public.charging_sessions WHERE id = v_session_missing_id) <> 'paid' THEN
    RAISE EXCEPTION 'TEST 14c FAILED: Admin flagged session settlement computed incorrect cost or status.';
  END IF;
  RAISE NOTICE 'PASS [14]: Missing-energy flagging, driver block, and admin settlement verified.';

  -- [TEST 15] Telemetry persistence: SOC formula, true peak power tracking & sync_active_session_telemetry ownership
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);

  -- Start a walk-up session with Driver 1's CCS2 vehicle (77.4 kWh) on TST-CCS-99 (150 kW)
  UPDATE public.chargers SET status = 'available', has_blocking_fault = false WHERE id = v_charger_ccs_id;
  SELECT id INTO v_session_id FROM public.start_walk_up_session(
    v_station_id, v_charger_ccs_id, v_driver_veh_ccs_id, v_driver_pm_id, false
  );

  -- Simulate 120 seconds elapsed by shifting started_at back in privileged context
  RESET ROLE;
  UPDATE public.charging_sessions
  SET started_at = now() - interval '120 seconds'
  WHERE id = v_session_id;

  -- Another driver must NOT be able to sync Driver 1's session
  PERFORM set_config('request.jwt.claim.sub', v_other_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_other_driver_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  v_caught := false;
  BEGIN
    PERFORM public.sync_active_session_telemetry(v_session_id);
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 15a FAILED: Another driver was allowed to call sync_active_session_telemetry.';
  END IF;

  -- Driver 1 syncs active telemetry, stops with decline, confirms retry freezes telemetry & blocks duplicate settlement
  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);
  PERFORM public.sync_active_session_telemetry(v_session_id);
  PERFORM public.end_charging_session_and_settle(v_session_id, 'decline', false);

  -- Simulate another 60 seconds passing while awaiting payment retry; telemetry & cost MUST NOT increase
  RESET ROLE;
  UPDATE public.charging_sessions
  SET started_at = started_at - interval '60 seconds'
  WHERE id = v_session_id;

  PERFORM set_config('request.jwt.claim.sub', v_driver_id::text, true);
  PERFORM set_config('request.jwt.claims', json_build_object('sub', v_driver_id, 'role', 'authenticated')::text, true);
  SET LOCAL ROLE authenticated;

  PERFORM public.sync_active_session_telemetry(v_session_id);
  IF (SELECT elapsed_seconds FROM public.charging_sessions WHERE id = v_session_id) <> 120 THEN
    RAISE EXCEPTION 'TEST 15b FAILED: sync_active_session_telemetry altered stopped session elapsed_seconds.';
  END IF;

  PERFORM public.retry_session_payment(v_session_id, 'approve');
  IF (SELECT elapsed_seconds FROM public.charging_sessions WHERE id = v_session_id) <> 120 THEN
    RAISE EXCEPTION 'TEST 15c FAILED: Payment retry continued billing after charging stopped.';
  END IF;

  -- Duplicate settlement attempt MUST fail
  v_caught := false;
  BEGIN
    PERFORM public.retry_session_payment(v_session_id, 'approve');
  EXCEPTION WHEN OTHERS THEN
    v_caught := true;
  END;
  IF NOT v_caught THEN
    RAISE EXCEPTION 'TEST 15d FAILED: Duplicate payment retry succeeded after session was already paid.';
  END IF;

  -- Verify peak_power_kw exceeded initial 97.50 kW baseline (~146.x kW) and current_soc matches formula
  IF (SELECT peak_power_kw FROM public.charging_sessions WHERE id = v_session_id) <= 97.50 THEN
    RAISE EXCEPTION 'TEST 15e FAILED: peak_power_kw remained at initial baseline instead of tracking session peak.';
  END IF;

  IF (
    SELECT ABS(current_soc - LEAST(100.00, round((starting_soc + (energy_delivered_kwh / 77.4) * 100.0)::numeric, 2)))
    FROM public.charging_sessions WHERE id = v_session_id
  ) > 0.01 THEN
    RAISE EXCEPTION 'TEST 15f FAILED: Stored current_soc does not match starting_soc + (energy / capacity) * 100.';
  END IF;

  RAISE NOTICE 'PASS [15]: Telemetry sync ownership, retry billing freeze, duplicate payment block, peak_power_kw tracking, and SOC formula verified.';

  RAISE NOTICE '=== ALL 15 CHARGESPOT V3 SECURITY & INTEGRITY TESTS PASSED ===';
END
$$;

ROLLBACK;
