# ChargeSpot — Smart EV Charging Station Locator and Booking System

ChargeSpot is a responsive React, TypeScript, and Tailwind CSS web application supporting two distinct operational interfaces:

1. **Driver Interface (Mobile-Friendly & Desktop Responsive)**
   - Sign in & driver registration flow
   - Vehicle garage & payment method management
   - Interactive station locator map and filterable station directory (distance, price, connector type, real-time bay availability)
   - Slot reservation, modification, cancellation, and confirmation codes
   - Check-in, live charging session console, session end, and itemized cost calculation

2. **System Admin Dashboard (Desktop Sidebar Workspace)**
   - Network overview KPIs, charger utilization metrics, and reservation/cancellation trend charts
   - Charging station and individual bay management with real-time status updates
   - Flagged & out-of-service charger maintenance queue
   - Driver and administrator account management
   - Usage and revenue reporting with CSV export

## Current Architecture & Simulated Services

This first iteration runs entirely with realistic client-side sample data and modular service boundaries so all flows can be tested interactively without requiring external credentials:

- **Supabase Readiness**: `src/lib/supabase.ts` and `supabase/schema.sql` define the normalized relational schema, table constants, and environment variable hooks (`VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`).
- **Simulated Charger IoT Sensor (`src/services/simulatedIoT.ts`)**: Simulates live charging power draw (kW), kWh delivery accumulation, and battery state-of-charge progression.
- **Simulated Payment Gateway (`src/services/simulatedPayment.ts`)**: Simulates card pre-authorization and final session cost capture.

## Local Development

```bash
npm install
npm run dev
```

Build and type-check:

```bash
npm run lint
npm run build
```
