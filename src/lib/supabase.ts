import { createClient, SupabaseClient } from '@supabase/supabase-js';
import { AccountStatus, UserAccount, UserRole } from '../types/chargespot';

/**
 * Supabase Client Configuration & Auth Profile Helpers
 *
 * Uses ONLY the public browser anon key (`VITE_SUPABASE_ANON_KEY`) and project URL
 * (`VITE_SUPABASE_URL`). Never expose `SUPABASE_SERVICE_ROLE_KEY` in frontend code.
 */

export const SUPABASE_TABLES = {
  PROFILES: 'profiles',
  VEHICLES: 'vehicles',
  PAYMENT_METHODS: 'payment_methods',
  STATIONS: 'stations',
  CHARGERS: 'chargers',
  RESERVATIONS: 'reservations',
  CHARGING_SESSIONS: 'charging_sessions',
  CHARGER_FLAGS: 'charger_flags',
  HISTORICAL_RECORDS: 'historical_records',
} as const;

export interface SupabaseConfigStatus {
  configured: boolean;
  urlPresent: boolean;
  anonKeyPresent: boolean;
  modeLabel: string;
}

const supabaseUrl = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() ?? '';
const supabaseAnonKey = (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ?? '';

export function getSupabaseConfigStatus(): SupabaseConfigStatus {
  const urlPresent = supabaseUrl.length > 0;
  const anonKeyPresent = supabaseAnonKey.length > 0;
  const configured = urlPresent && anonKeyPresent;

  return {
    configured,
    urlPresent,
    anonKeyPresent,
    modeLabel: configured
      ? 'Supabase Connected'
      : 'Local Sample Data Preview (Supabase-Ready)',
  };
}

export function isSupabaseConfigured(): boolean {
  return getSupabaseConfigStatus().configured;
}

export const supabase: SupabaseClient | null = isSupabaseConfigured()
  ? createClient(supabaseUrl, supabaseAnonKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    })
  : null;

interface ProfileRow {
  id: string;
  email: string;
  full_name: string;
  phone: string | null;
  role: string;
  status: string;
  created_at: string;
  is_demo_seed?: boolean;
}

function mapProfileRowToUserAccount(row: ProfileRow): UserAccount {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone ?? '',
    role: row.role === UserRole.ADMIN ? UserRole.ADMIN : UserRole.DRIVER,
    status:
      row.status === AccountStatus.SUSPENDED
        ? AccountStatus.SUSPENDED
        : AccountStatus.ACTIVE,
    createdAt: row.created_at,
    ...(row.is_demo_seed ? { isDemoSeed: true } : {}),
  };
}

export async function fetchSupabaseProfile(userId: string): Promise<{
  profile: UserAccount | null;
  error?: string;
}> {
  if (!supabase) {
    return { profile: null, error: 'Supabase client is not configured.' };
  }

  const { data, error } = await supabase
    .from(SUPABASE_TABLES.PROFILES)
    .select('id, email, full_name, phone, role, status, created_at, is_demo_seed')
    .eq('id', userId)
    .single();

  if (error) {
    return {
      profile: null,
      error: error.message || 'Failed to fetch user profile from public.profiles.',
    };
  }

  if (!data) {
    return {
      profile: null,
      error: 'No user profile found in public.profiles for this account.',
    };
  }

  return {
    profile: mapProfileRowToUserAccount(data as ProfileRow),
  };
}
