# ChargeSpot — Smart EV Charging Station Locator and Booking System

ChargeSpot is a responsive full-stack EV charging station locator, reservation, live charging session, and network administration platform built with React, TypeScript, Tailwind CSS, and Supabase PostgreSQL.

It supports dual operating modes:
- **Live Supabase Mode**: Activated when `VITE_SUPABASE_URL` and `VITE_SUPABASE_ANON_KEY` are configured. Uses Supabase Auth (`signInWithPassword`, `signUp`, `signOut`) and live PostgreSQL tables, triggers, Row Level Security (RLS), and `SECURITY DEFINER` transactional RPCs.
- **Local Preview Mode**: Automatically enabled when Supabase environment variables are absent, using client-side sample data (`src/data/sampleData.ts`) and `localStorage` persistence (`src/lib/storage.ts`) with quick role preview switching for evaluation.

> **Simulation Notice**: Payment processing (`src/services/simulatedPayment.ts`) and Charger IoT hardware telemetry (`src/services/simulatedIoT.ts`) operate as **simulated services** for pre-authorization, payment capture/retry, OCPP-style charger handshakes, and charging power/energy/SOC modeling. No real payment card networks or physical charging hardware are connected.

---

## Production Deployment

- **Hosting Platform**: Vercel
- **Production URL**: `https://chargespot-app.vercel.app`
- **Source Repository**: `https://github.com/rahafmunif/ChargeSpot-App` *(Private Repository)*
- **Live Deployment Verification**: Both **Admin** and **Driver** sign-in flows were successfully tested against live Supabase connectivity on the deployed Vercel site.

---

## Core Features

### Driver Portal (Mobile-Friendly & Desktop Responsive)
- **Authentication & Account Onboarding (`src/components/shared/AuthView.tsx`)**: Email/password sign-in and driver registration via Supabase Auth, with automatic provisioning of `driver` profiles in `public.profiles` and enforcement of `suspended` account blocks.
- **Station Locator & Filtering (`src/components/driver/StationLocator.tsx`, `src/components/driver/StationDetailModal.tsx`)**: Interactive station map and directory with combined filtering by search query, distance (km), connector type (`CCS2`, `Type 2`, `CHAdeMO`, `NACS`), maximum per-kWh price, and real-time charger availability, showing matching bay counts and charger-level pricing.
- **Vehicle Garage & Tokenized Payment Methods (`src/components/driver/DriverProfileView.tsx`)**: Add, edit, delete, and set default EVs (make, model, year, license plate, connector type, battery capacity in kWh) and tokenized simulated payment methods (`brand`, `last4`, expiration, `tok_sim_...` token—no PAN/CVV stored).
- **Reservations & Concurrency Protection (`src/components/driver/ReservationModal.tsx`, `src/components/driver/BookingsView.tsx`)**:
  - Book slots with vehicle-connector compatibility checks, overlap exclusion, server-calculated estimated cost, and simulated pre-authorization.
  - Modify reservations (enforced 30-minute cutoff before start time) and cancel bookings with automatic pre-authorization voiding.
  - View booking confirmations, confirmation codes, and full reservation history (preserved via snapshots even if a station or charger is later removed).
- **Check-In, Walk-Up & Live Charging (`src/components/driver/ActiveSessionView.tsx`)**:
  - Check in within the `[-15 min, +10 min]` window around the reservation start time, or start an immediate walk-up session on an available charger.
  - Monitor server-synchronized elapsed time, energy delivered (kWh), live power (kW), peak power (kW), battery SOC (`min(100, starting_soc + (energy_delivered_kwh / battery_capacity_kwh) * 100)`), and running cost.
  - Stop charging, handle missing-energy fault flags or simulated payment decline/timeout retries without re-billing stopped sessions, and inspect itemized receipts.
- **Hardware Issue Reporting**: Drivers can flag faulty chargers (advisory or blocking safety faults) directly from the station detail view.

### System Admin Console (Desktop Sidebar Workspace)
- **Network Overview (`src/components/admin/AdminOverview.tsx`)**: Real-time KPIs across stations, charger port statuses, active sessions, collected revenue, delivered energy, and open fault alerts.
- **Stations & Chargers Management (`src/components/admin/StationsManager.tsx`)**:
  - Create stations (with zero auto-generated chargers), edit station details/hours/coordinates, and safely delete stations (blocked when active/upcoming reservations or active sessions exist; historical records remain preserved via snapshots).
  - Add, edit, delete, and update statuses (`available`, `reserved`, `occupied`, `out_of_service`) for individual charger ports with unique `port_id`, `AC`/`DC` type, max kW, and charger-level per-kWh pricing, plus simulated IoT status synchronization.
- **Flagged & Out-of-Service Maintenance Queue (`src/components/admin/FlaggedChargersView.tsx`)**: Manage driver-reported and system-flagged chargers, toggle blocking severity, update maintenance notes, resolve flags, restore charger availability, and settle `flagged_missing_energy` sessions via `admin_resolve_flagged_session`.
- **User Account Governance (`src/components/admin/UsersManager.tsx`)**: Filter accounts, inspect vehicle/booking counts, update roles (`driver` / `admin`), and suspend/activate accounts with self-protection and last-active-admin guards.
- **Reporting & Analytics (`src/components/admin/ReportsAnalyticsView.tsx`, `src/services/reportingService.ts`)**:
  - Daily, weekly, and monthly views for usage & collected revenue, bay utilization, reservation/cancellation/no-show trends, and entity-level rankings.
  - Client-side RFC-4180 CSV and OOXML `.xlsx` exports (`src/lib/exportUtils.ts`).
- **System Logs & Local Export Snapshots (`src/components/admin/SystemLogsBackupView.tsx`, `src/services/backupService.ts`)**: Browse immutable `historical_records` audit entries and export/validate sanitized JSON workspace snapshots (for local preview or offline export).

---

## Technology Stack & Development Environment

- **Frontend**: React (`19`), TypeScript, Tailwind CSS (`v4`), and Vite (`8`) (with `lucide-react`)
- **Backend**: Supabase (`@supabase/supabase-js` v2) and PostgreSQL Functions (`PL/pgSQL` triggers and `SECURITY DEFINER` RPCs)
- **Database**: PostgreSQL (`pgcrypto`, `btree_gist`, `pg_cron`), Row Level Security (RLS)
- **Code Editor**: Visual Studio Code
- **Runtime**: Node.js
- **Package Manager**: Bun
- **Version Control**: Git and GitHub
- **Authentication**: Supabase Auth
- **Hosting**: Vercel
- **Backup and Recovery**: GitHub Actions and GPG (AES-256)
- **Testing & Tooling**: `tsx --test`, `tsc --noEmit`, Vite build, and PostgreSQL verification script (`supabase/tests/verify_chargespot_security_and_integrity.sql`)
- **AI-Assisted Development**: Google AI Studio, Gemini, and ChatGPT (used for code generation, debugging, documentation, and implementation guidance)

### Project Structure

```text
├── index.html                                  # HTML entry & metadata
├── package.json                                # Scripts and dependencies
├── bun.lock                                    # Locked Bun dependency graph
├── vite.config.ts                              # Vite build & dev server config
├── .env.example                                # Environment variable placeholders
├── .gitignore                                  # Excludes .env*, dist/, node_modules/
├── src/
│   ├── App.tsx                                 # Role-based shell & portal routing
│   ├── context/AppStateContext.tsx             # Unified state orchestration (Supabase & preview)
│   ├── lib/
│   │   ├── supabase.ts                         # Supabase client & profile loader
│   │   ├── storage.ts                          # Local preview storage & schema migration helpers
│   │   └── exportUtils.ts                      # CSV & minimal OOXML (.xlsx) generators
│   ├── services/
│   │   ├── supabaseDataService.ts              # Authenticated Supabase queries & RPC wrappers
│   │   ├── domainOperations.ts                 # Validation, pricing, & local domain rules
│   │   ├── reportingService.ts                 # KPI, utilization, trend, & revenue calculations
│   │   ├── simulatedIoT.ts                     # Simulated charger handshake & telemetry model
│   │   ├── simulatedPayment.ts                 # Simulated pre-auth, void, & payment capture
│   │   ├── auditHistoryService.ts              # Local atomic history commit & retry helper
│   │   └── backupService.ts                    # Sanitized local JSON snapshot export/validation
│   ├── components/
│   │   ├── driver/                             # Driver locator, bookings, session, profile UI
│   │   ├── admin/                              # Admin dashboard, stations, flags, users, reports UI
│   │   └── shared/                             # AuthView, status indicators, simulation notices
│   ├── data/sampleData.ts                      # Preview-mode sample stations, users, & sessions
│   └── types/chargespot.ts                     # Shared TypeScript interfaces & enums
├── supabase/
│   ├── schema.sql                              # Canonical hardened PostgreSQL schema
│   ├── seed_sample_stations.sql                # Optional idempotent sample stations/chargers seed
│   ├── migrations/
│   │   ├── 20261130000000_chargespot_v3_init.sql
│   │   └── 20261201000000_fix_charging_telemetry_persistence.sql
│   └── tests/
│       └── verify_chargespot_security_and_integrity.sql
└── tests/
    └── chargespot.test.ts                      # Automated unit & RPC contract tests
```

---

## Live Supabase PostgreSQL Integration

In connected mode, ChargeSpot reads and persists operational data across all nine relational tables defined in `supabase/schema.sql` (`SUPABASE_TABLES` in `src/lib/supabase.ts`):

1. `public.profiles` — User metadata, `role` (`driver` | `admin`), and `status` (`active` | `suspended`), linked to `auth.users(id)`.
2. `public.stations` — Charging hub locations, coordinates, operating hours, amenities, and reference pricing.
3. `public.chargers` — Individual charging bays with unique `port_id`, `connector_type`, `charging_type` (`AC` | `DC`), `max_power_kw`, charger-level `price_per_kwh`, `status`, fault flags, and telemetry metadata.
4. `public.vehicles` — Driver-owned EV profiles (`connector_type`, `battery_capacity_kwh`, license plate, default flag).
5. `public.payment_methods` — Tokenized simulated payment descriptors (`brand`, `last4`, expiry, `simulated_token` with check constraints blocking raw 12–19 digit PANs).
6. `public.reservations` — Time-window bookings with `btree_gist` exclusion constraint (`reservations_no_overlap_excl`) preventing concurrent overlapping reservations on the same charger, plus snapshot columns preserving historical station/charger details after deletion.
7. `public.charging_sessions` — Active and completed charging sessions storing `started_at`, `ended_at`, `elapsed_seconds`, `energy_delivered_kwh`, `current_power_kw`, `peak_power_kw`, `starting_soc`, `current_soc`, `battery_capacity_kwh_snapshot`, `total_cost`, `payment_status`, and `status`.
8. `public.charger_flags` — Hardware/safety issue reports, blocking severity flags, maintenance notes, and resolution timestamps.
9. `public.historical_records` — Append-only audit log capturing `previous_values`, `new_values`, `actor_id`, `actor_name`, `source`, and `timestamp`.

### Server-Side Transactional RPCs
Protected driver and settlement workflows execute exclusively through `SECURITY DEFINER` PostgreSQL functions (direct `INSERT`/`UPDATE`/`DELETE` on `reservations`, `charging_sessions`, and `historical_records` are blocked for drivers):
- `create_reservation` — Validates ownership, compatibility, charger readiness, overlap exclusion, server-calculated cost, and simulated pre-auth.
- `modify_reservation` — Enforces ownership, 30-minute modification cutoff, vehicle compatibility, and overlap checks.
- `cancel_reservation` — Cancels eligible bookings, voids pre-auth, and releases charger holds.
- `check_in_and_start_session` & `start_walk_up_session` — Enforces `[-15 min, +10 min]` check-in window, charger occupancy, and session initialization.
- `sync_active_session_telemetry` — Accepts only `p_session_id`, verifies active ownership, and computes deterministic server-side energy, power, peak power, SOC, and cost via `compute_simulated_session_telemetry` without accepting client-supplied telemetry.
- `end_charging_session_and_settle` & `retry_session_payment` — Settles sessions using the same authoritative server telemetry model, freezes stopped telemetry once `ended_at` is set, blocks duplicate payments, and handles missing-energy flags or simulated gateway declines/timeouts.
- `reconcile_expired_reservations` — Automatically reconciles unattended bookings past their check-in window.
- `record_simulated_iot_telemetry` & `admin_resolve_flagged_session` — Restricted to active administrators / `service_role`.

---

## Supabase Authentication, RBAC, and RLS

- **Authentication**: `src/context/AppStateContext.tsx` uses `supabase.auth.signInWithPassword`, `supabase.auth.signUp`, `supabase.auth.getSession`, `supabase.auth.onAuthStateChange`, and `supabase.auth.signOut`. Sessions restore automatically on reload, and `src/services/supabaseDataService.ts` (`ensureAuthenticatedSession` / `invokeAuthenticatedRpc`) refreshes expiring JWTs before calling RPCs so `anon` fallback cannot occur.
- **Role-Based Access Control (RBAC)**:
  - `handle_new_user()` trigger automatically creates a `public.profiles` row upon `auth.users` signup and strictly forces `role = 'driver'` and `status = 'active'` (ignoring spoofed signup metadata).
  - Active `admin` users are routed to the Admin Console; active `driver` users are routed to the Driver Portal.
  - Sample-account quick login and UI role switching are disabled whenever Supabase is connected.
- **Row Level Security (RLS) & Trigger Guards**:
  - RLS is enabled across all 9 public tables (`28` active policies in the hardened schema).
  - Helper functions `public.is_active_user()` and `public.is_active_admin()` block `suspended` users from reading or mutating protected data.
  - `guard_profile_changes()` blocks non-admins from changing their `role`, `status`, or `is_demo_seed`, and prevents self-suspension or suspending/demoting the last active administrator.
  - `guard_station_delete()` and `guard_charger_delete()` block deletions when active/upcoming reservations or active charging sessions exist, while preserving historical rows with `ON DELETE SET NULL` and snapshot columns.

---

## Automatic Reservation Expiration & Charger Release

- **Scheduled Background Reconciliation (`pg_cron`)**: Supabase `pg_cron` is configured to execute `reconcile_expired_reservations_internal()` **every minute**, ensuring expired bookings are reconciled automatically in the background regardless of whether any client application session is open.
- **On-Demand & Load-Time Reconciliation**: `reconcile_expired_reservations()` (wrapping `reconcile_expired_reservations_internal()`) also executes on operational data loads and explicit reconciliations:
  - Marks `reserved` bookings past `start_time + 10 minutes` (without check-in) as `no_show`.
  - Voids simulated pre-authorizations (`voided`) for unattended bookings.
  - Releases `reserved` holds back to `available` (or `out_of_service` when an active blocking fault exists) and synchronizes bay statuses with active sessions and imminent holds (`<= 2 hours` ahead).

---

## Historical Records & Audit Logging

- Database triggers (`audit_station_changes`, `audit_charger_changes`, `audit_profile_governance_changes`, `audit_charger_flag_changes`) automatically record station, charger, user governance, and flag mutations in `public.historical_records` with `previous_values`, `new_values`, `actor_id`, `actor_name`, `source`, and `timestamp`.
- `prevent_historical_record_mutation()` makes `public.historical_records` strictly append-only (`UPDATE` and `DELETE` are rejected even at the database level), and RLS restricts read access to active administrators.

---

## Reporting & Analytics

- `src/services/reportingService.ts` computes all metrics strictly from persisted operational records (zero fabricated series):
  - **Collected Revenue & Energy**: Counts only `completed` + `paid` charging sessions.
  - **Utilization**: Computed across operational bay-hours in the selected period (`daily`, `weekly`, `monthly`), handling zero denominators safely.
  - **Reservation Trends**: Tracks reservations, cancellations, no-shows, completed sessions, revenue, and utilization over time.
  - **Entity Analysis & Export**: Compares stations or individual charger ports and exports reports to UTF-8 CSV and uncompressed OOXML `.xlsx` workbooks (`src/lib/exportUtils.ts`).

---

## Simulated Payment Gateway & Charger IoT Sensor

- **Simulated Payment Gateway (`src/services/simulatedPayment.ts` & server-side RPC logic)**:
  - Stores tokenized descriptors only (`tok_sim_...` + `brand` + `last4`).
  - Supports deterministic gateway test behaviors (`approve`, `decline`, `timeout`; cards ending in `0000` simulate pre-auth decline).
  - Generates `SIM-AUTH-*`, `SIM-VOID-*`, and `SIM-PAY-*` references and supports post-session payment retries without altering stopped charging telemetry.
- **Simulated Charger IoT Sensor (`src/services/simulatedIoT.ts` & `compute_simulated_session_telemetry`)**:
  - Models ramp-up, harmonic fluctuation, >65%/80%/90% SOC tapering, cumulative kWh delivery, peak kW tracking, and battery SOC capping at `100%`.
  - Supports simulating charger offline/missing-energy faults that flag the session (`flagged_missing_energy`) and apply a blocking fault (`has_blocking_fault = true`) until cleared by an administrator.

---

## Encrypted Database Backup & Recovery (External GitHub Actions Workflow)

In addition to the in-app JSON snapshot export (`SystemLogsBackupView`), an external encrypted backup and recovery workflow is configured via GitHub Actions:

- **Mechanism & Encryption**:
  - Automated GitHub Actions workflow (using GitHub Secrets stored outside this repository) dumps the Supabase PostgreSQL database, encrypts the archive using **AES-256 encryption via GPG**, and generates a **SHA-256 artifact digest**.
  - **Backup Artifact**: `chargespot-backup`
  - **Latest Verified Artifact Size**: `180 KB`
  - **Retention Period**: `30 days`
  - **Intended Daily Schedule**: `3:17 AM Saudi time` (`00:17 UTC`), subject to standard GitHub Actions cron scheduling delays.
- **Verified Scheduled Backup Executions**:
  - **Scheduled Backup Run #4**: December 4, 2026, at 3:17 AM Saudi time — **Successful** (duration: `1 minute 50 seconds`).
  - **Scheduled Backup Run #5**: December 5, 2026, at 9:40 AM Saudi time — **Successful** (duration: `1 minute 47 seconds`).
  - A temporary **Schedule Test** workflow was successfully verified and subsequently disabled.
- **Isolated Database Recovery Verification**:
  - An isolated end-to-end recovery test restored **9 application tables**, **109 application records**, **4 authentication accounts** (`auth.users`), and **4 authentication identities** (`auth.identities`).
  - Passed **108 table permission checks** and restored **28 RLS policies**.
  - Completed successful **Admin** and **Driver** login tests and role-scoped application data access after recovery.
  - Completed successful modification of restored data in the isolated recovery environment without affecting the original production database.
  - *Scope Note*: This recovery test validates restoration of the PostgreSQL schema, application data, authentication accounts/identities, table permissions, and RLS policies; it is not a complete restoration of all Supabase platform settings (such as external dashboard configurations or project-level platform secrets).

---

## Local Installation & Environment Variables

### Prerequisites
- **Bun** and **Node.js** 20+
- A Supabase project (optional—omit Supabase variables to run in Local Preview Mode)

### 1. Install Dependencies
Using Bun (macOS/Linux):
```bash
bun install --frozen-lockfile
```

Using Windows PowerShell:
```powershell
bun.cmd install --frozen-lockfile
```

### 2. Configure Environment Variables
Create `.env.local` using `.env.example` as a template (`.env*` files are excluded from Git by `.gitignore`):

```bash
cp .env.example .env.local
```

Configure only the live Supabase public connection variables in `.env.local` (never commit `.env.local` or any private secrets):

| Variable | Scope | Description |
|---|---|---|
| `VITE_SUPABASE_URL` | Client (Public) | Your Supabase project URL (`https://<project-ref>.supabase.co`). Leave empty for Local Preview Mode. |
| `VITE_SUPABASE_ANON_KEY` | Client (Public) | Your Supabase public anon / publishable browser key. **Never** use `service_role` or `sb_secret_*` keys in `VITE_*` variables. |
| `GEMINI_API_KEY` | Server (Optional) | Reserved placeholder in `.env.example` for server-side Gemini API usage if enabled (not required for live Supabase mode). |
| `APP_URL` | Server (Optional) | Hosting URL placeholder in `.env.example`. |

### 3. Run Locally
Using Bun (macOS/Linux):
```bash
bun run dev --host 127.0.0.1
```

Using Windows PowerShell:
```powershell
bun.cmd run dev --host 127.0.0.1
```

The application is accessible locally at `http://localhost:3000`.

---

## Vercel Build Configuration

When deploying ChargeSpot on Vercel:

| Setting | Value |
|---|---|
| **Framework / Application Preset** | `Vite` |
| **Root Directory** | `./` |
| **Install Command** | `bun install --frozen-lockfile` |
| **Build Command** | `bun run build` |
| **Output Directory** | `dist` |
| **Environment Variables** | `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY` |

---

## Database Setup & Migration Instructions

If connecting to a live Supabase project:

1. **Apply Base Schema or Migrations** in the Supabase Dashboard SQL Editor (or via Supabase CLI):
   - For a **fresh database**, run `supabase/schema.sql` (contains the full hardened V3 schema, triggers, RLS policies, grants, and unified server-side telemetry functions).
   - For **incremental migration** from an earlier V3 schema:
     1. `supabase/migrations/20261130000000_chargespot_v3_init.sql`
     2. `supabase/migrations/20261201000000_fix_charging_telemetry_persistence.sql`
2. **Optional Sample Stations Seed**:
   - Run `supabase/seed_sample_stations.sql` to idempotently insert 6 sample stations and 21 charger ports (does not alter `auth.users`, `public.profiles`, or RLS policies).
3. **Promote Initial System Admin**:
   - Register an account through the app (or create a user in Supabase Authentication). New signups always default to `role = 'driver'`.
   - Promote the designated administrator in the Supabase SQL Editor:
     ```sql
     UPDATE public.profiles
     SET role = 'admin'
     WHERE email = '<admin-account-email>';
     ```
4. **Verify Database Security & Integrity (Optional)**:
   - Run `supabase/tests/verify_chargespot_security_and_integrity.sql` in the Supabase SQL Editor. It executes 15 automated assertions inside a transaction ending with `ROLLBACK;`, leaving no test data behind.

---

## Testing, Linting & Build Commands

The following scripts are defined in `package.json` and executed via Bun:

| Bun Command | Underlying `package.json` Script | Purpose |
|---|---|---|
| `bun run test` | `tsx --test tests/chargespot.test.ts` | Runs automated unit & RPC contract tests. |
| `bun run lint` | `tsc --noEmit` | Runs TypeScript type-checking. |
| `bun run build` | `vite build` | Builds the production bundle into `dist/`. |
| `bun run preview` | `vite preview` | Previews the built `dist/` bundle locally. |
| `bun run clean` | `rm -rf dist server.js` | Removes `dist/` and `server.js`. |

---

## Verification Status

### Verified Results
- **Local Dependency Installation**: Verified using Bun (`bun install --frozen-lockfile` / `bun.cmd install --frozen-lockfile`).
- **Local Application Startup**: Verified startup through Visual Studio Code at `http://localhost:3000`.
- **Live Database Connectivity**: Verified live Supabase PostgreSQL connectivity and background `pg_cron` execution of `reconcile_expired_reservations_internal()` every minute.
- **Production Deployment on Vercel**: Verified deployment at `https://chargespot-app.vercel.app`.
- **Deployed Authentication Flows**: Verified Admin and Driver login tests on the deployed Vercel website.
- **Automatic Encrypted Database Backups**: Verified scheduled GitHub Actions backup Runs #4 and #5 (`chargespot-backup`, `180 KB`, AES-256 via GPG, SHA-256 artifact digest, 30-day retention).
- **Isolated Database Recovery Testing**: Verified restoration of 9 tables, 109 records, 4 auth accounts, 4 auth identities, 108 permission checks, 28 RLS policies, post-recovery Admin/Driver logins, and isolated data modifications without impacting the original database.
- **Final Testing Results**: 69 documented test cases, 68 passed, 0 failed, and 1 not tested.
- **Automated Testing**: All 17 automated tests passed, including 12 existing tests and 5 scalability tests.
- **Scalability Testing**: Reporting functions were tested with up to 100,000 sample records.
- **Database Performance**: A query on 50,000 sample reservations completed in 27.411 ms.
- **Concurrency Testing**: Reservation overlap prevention, database locking, and data integrity were successfully tested.
### Tests & Integrations Not Performed
- **Live Payment Processing & Physical Charger Hardware**: Real merchant payment gateway transactions and physical OCPP charger hardware telemetry tests have not been performed, as both integrations remain simulated by design.
- **Full Supabase Platform-Level Restore**: Complete restoration of all external Supabase project/platform dashboard settings outside the PostgreSQL database dump has not been performed.
- **Multiple Backend Instances**: Deployment across multiple independent backend instances and full end-to-end load testing are deferred to a future release.
- **SQL Security Test Re-Execution**: No fresh rerun of the SQL security and integrity verification script is claimed as part of this documentation update.
---

## Team Collaboration Instructions

- **Branch & PR Workflow**: Create feature or bugfix branches off `main` (`feat/<scope>`, `fix/<scope>`), and open pull requests for review before merging.
- **Pre-Commit Security Checks**:
  - Never commit `.env`, `.env.local`, `dist/`, database credentials, `service_role` keys, or personal account details.
  - Keep `.env.example` limited strictly to empty/placeholder values.
- **Schema & Migration Discipline**:
  - Never modify historical already-applied migrations; add new timestamped SQL files under `supabase/migrations/` and keep `supabase/schema.sql` and `supabase/tests/verify_chargespot_security_and_integrity.sql` synchronized.
  - Preserve existing RLS policies, `SECURITY DEFINER` RPC permissions, and append-only `historical_records` triggers.
- **Pre-Push Checks**:
  ```bash
  bun run test
  bun run lint
  bun run build
  ```
