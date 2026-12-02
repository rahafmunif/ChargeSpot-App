-- ============================================================================
-- ChargeSpot — Optional & Idempotent Sample Stations / Chargers Seed Script
-- ============================================================================
-- Purpose:
--   Seeds 6 sample charging stations and 21 charger ports into `public.stations`
--   and `public.chargers` for initial evaluation or staging environments.
--
-- Safety guarantees:
--   - Does NOT modify `auth.users` or `public.profiles`.
--   - Does NOT disable Row Level Security (RLS) or alter grants/policies.
--   - Does NOT delete or truncate any existing operational records.
--   - Idempotent: safe to run multiple times without creating duplicates
--     (matches stations by name and chargers by unique `port_id`).
--
-- Usage:
--   Paste and run in the Supabase Dashboard SQL Editor (or execute via psql)
--   AFTER applying `supabase/schema.sql`.
-- ============================================================================

DO $$
DECLARE
  v_station_id uuid;
BEGIN
  -- 1. Embarcadero Solar Hub (4 ports)
  SELECT id INTO v_station_id
  FROM public.stations
  WHERE lower(name) = lower('Embarcadero Solar Hub')
  LIMIT 1;

  IF v_station_id IS NULL THEN
    INSERT INTO public.stations (
      name, address, city, distance_km, map_x, map_y, latitude, longitude,
      price_per_kwh, operating_hours, amenities, is_demo_seed
    )
    VALUES (
      'Embarcadero Solar Hub',
      '420 Embarcadero Promenade',
      'San Francisco, CA',
      1.4, 62, 32, 37.7955, -122.3937,
      0.32,
      '24/7',
      ARRAY['Covered Canopy', 'Restrooms', 'Cafe', 'Wi-Fi'],
      true
    )
    RETURNING id INTO v_station_id;
  END IF;

  INSERT INTO public.chargers (
    port_id, station_id, bay_code, connector_type, charging_type,
    max_power_kw, price_per_kwh, status, is_flagged, has_blocking_fault,
    last_status_source, iot_online, is_demo_seed
  ) VALUES
    ('EMB-A1', v_station_id, 'Bay A1', 'CCS2', 'DC', 350, 0.44, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('EMB-A2', v_station_id, 'Bay A2', 'CCS2', 'DC', 350, 0.44, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('EMB-A3', v_station_id, 'Bay A3', 'NACS', 'DC', 250, 0.42, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('EMB-A4', v_station_id, 'Bay A4', 'Type 2', 'AC', 22, 0.32, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true)
  ON CONFLICT (port_id) DO NOTHING;

  -- 2. Civic Center Plaza Chargers (4 ports)
  SELECT id INTO v_station_id
  FROM public.stations
  WHERE lower(name) = lower('Civic Center Plaza Chargers')
  LIMIT 1;

  IF v_station_id IS NULL THEN
    INSERT INTO public.stations (
      name, address, city, distance_km, map_x, map_y, latitude, longitude,
      price_per_kwh, operating_hours, amenities, is_demo_seed
    )
    VALUES (
      'Civic Center Plaza Chargers',
      '155 Grove Street',
      'San Francisco, CA',
      2.3, 38, 48, 37.7786, -122.4192,
      0.29,
      '05:00 – 23:30',
      ARRAY['Security Patrol', 'EV Valet', 'Grocery Nearby'],
      true
    )
    RETURNING id INTO v_station_id;
  END IF;

  INSERT INTO public.chargers (
    port_id, station_id, bay_code, connector_type, charging_type,
    max_power_kw, price_per_kwh, status, is_flagged, has_blocking_fault,
    last_status_source, iot_online, is_demo_seed
  ) VALUES
    ('CIV-B1', v_station_id, 'Bay B1', 'CCS2', 'DC', 150, 0.36, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('CIV-B2', v_station_id, 'Bay B2', 'CHAdeMO', 'DC', 100, 0.36, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('CIV-B3', v_station_id, 'Bay B3', 'Type 2', 'AC', 22, 0.29, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('CIV-B4', v_station_id, 'Bay B4', 'NACS', 'DC', 250, 0.38, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true)
  ON CONFLICT (port_id) DO NOTHING;

  -- 3. Mission Bay Tech Park (4 ports)
  SELECT id INTO v_station_id
  FROM public.stations
  WHERE lower(name) = lower('Mission Bay Tech Park')
  LIMIT 1;

  IF v_station_id IS NULL THEN
    INSERT INTO public.stations (
      name, address, city, distance_km, map_x, map_y, latitude, longitude,
      price_per_kwh, operating_hours, amenities, is_demo_seed
    )
    VALUES (
      'Mission Bay Tech Park',
      '1800 Owens Street',
      'San Francisco, CA',
      3.1, 74, 66, 37.7676, -122.3924,
      0.30,
      '24/7',
      ARRAY['Covered Garage', 'Lounge', 'Restrooms', 'Wi-Fi'],
      true
    )
    RETURNING id INTO v_station_id;
  END IF;

  INSERT INTO public.chargers (
    port_id, station_id, bay_code, connector_type, charging_type,
    max_power_kw, price_per_kwh, status, is_flagged, has_blocking_fault,
    last_status_source, iot_online, is_demo_seed
  ) VALUES
    ('MBP-M1', v_station_id, 'Bay M1', 'CCS2', 'DC', 250, 0.39, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('MBP-M2', v_station_id, 'Bay M2', 'NACS', 'DC', 250, 0.39, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('MBP-M3', v_station_id, 'Bay M3', 'CCS2', 'DC', 150, 0.37, 'out_of_service', false, false, 'Admin: Scheduled Maintenance (Sample Seed)', false, true),
    ('MBP-M4', v_station_id, 'Bay M4', 'Type 2', 'AC', 22, 0.30, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true)
  ON CONFLICT (port_id) DO NOTHING;

  -- 4. Presidio Green Corridor (3 ports)
  SELECT id INTO v_station_id
  FROM public.stations
  WHERE lower(name) = lower('Presidio Green Corridor')
  LIMIT 1;

  IF v_station_id IS NULL THEN
    INSERT INTO public.stations (
      name, address, city, distance_km, map_x, map_y, latitude, longitude,
      price_per_kwh, operating_hours, amenities, is_demo_seed
    )
    VALUES (
      'Presidio Green Corridor',
      '103 Montgomery Street',
      'San Francisco, CA',
      5.8, 20, 24, 37.8012, -122.4581,
      0.28,
      '06:00 – 22:00',
      ARRAY['Park Access', 'Restrooms', 'Bike Racks'],
      true
    )
    RETURNING id INTO v_station_id;
  END IF;

  INSERT INTO public.chargers (
    port_id, station_id, bay_code, connector_type, charging_type,
    max_power_kw, price_per_kwh, status, is_flagged, has_blocking_fault,
    last_status_source, iot_online, is_demo_seed
  ) VALUES
    ('PRS-P1', v_station_id, 'Bay P1', 'CCS2', 'DC', 150, 0.34, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('PRS-P2', v_station_id, 'Bay P2', 'Type 2', 'AC', 22, 0.28, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('PRS-P3', v_station_id, 'Bay P3', 'CHAdeMO', 'DC', 50, 0.32, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true)
  ON CONFLICT (port_id) DO NOTHING;

  -- 5. SoMa Express SuperHub (3 ports)
  SELECT id INTO v_station_id
  FROM public.stations
  WHERE lower(name) = lower('SoMa Express SuperHub')
  LIMIT 1;

  IF v_station_id IS NULL THEN
    INSERT INTO public.stations (
      name, address, city, distance_km, map_x, map_y, latitude, longitude,
      price_per_kwh, operating_hours, amenities, is_demo_seed
    )
    VALUES (
      'SoMa Express SuperHub',
      '790 Harrison Street',
      'San Francisco, CA',
      1.9, 54, 54, 37.7817, -122.3987,
      0.46,
      '24/7',
      ARRAY['350kW Ultra-Fast', 'Cafe', '24h Access'],
      true
    )
    RETURNING id INTO v_station_id;
  END IF;

  INSERT INTO public.chargers (
    port_id, station_id, bay_code, connector_type, charging_type,
    max_power_kw, price_per_kwh, status, is_flagged, has_blocking_fault,
    last_status_source, iot_online, is_demo_seed
  ) VALUES
    ('SOM-S1', v_station_id, 'Bay S1', 'CCS2', 'DC', 350, 0.48, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('SOM-S2', v_station_id, 'Bay S2', 'NACS', 'DC', 350, 0.48, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('SOM-S3', v_station_id, 'Bay S3', 'CCS2', 'DC', 350, 0.46, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true)
  ON CONFLICT (port_id) DO NOTHING;

  -- 6. Marina Waterfront Depot (3 ports)
  SELECT id INTO v_station_id
  FROM public.stations
  WHERE lower(name) = lower('Marina Waterfront Depot')
  LIMIT 1;

  IF v_station_id IS NULL THEN
    INSERT INTO public.stations (
      name, address, city, distance_km, map_x, map_y, latitude, longitude,
      price_per_kwh, operating_hours, amenities, is_demo_seed
    )
    VALUES (
      'Marina Waterfront Depot',
      '2140 Lombard Street',
      'San Francisco, CA',
      4.4, 35, 19, 37.7998, -122.4366,
      0.29,
      '24/7',
      ARRAY['Dining Nearby', 'Wi-Fi', 'Lighting'],
      true
    )
    RETURNING id INTO v_station_id;
  END IF;

  INSERT INTO public.chargers (
    port_id, station_id, bay_code, connector_type, charging_type,
    max_power_kw, price_per_kwh, status, is_flagged, has_blocking_fault,
    last_status_source, iot_online, is_demo_seed
  ) VALUES
    ('MAR-W1', v_station_id, 'Bay W1', 'NACS', 'DC', 250, 0.38, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('MAR-W2', v_station_id, 'Bay W2', 'CCS2', 'DC', 150, 0.37, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true),
    ('MAR-W3', v_station_id, 'Bay W3', 'Type 2', 'AC', 22, 0.29, 'available', false, false, 'Simulated IoT Service (Sample Seed)', true, true)
  ON CONFLICT (port_id) DO NOTHING;
END
$$;
