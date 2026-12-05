import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { APP_CONFIG } from '../config/appConfig';

export interface RuntimePublicConfig {
  supabaseConfigured: boolean;
  hasServiceRole: boolean;
  appName: string;
  supabaseUrl?: string;
  supabaseAnonKey?: string;
  singleUserMode?: boolean;
  hasPrimaryUser?: boolean;
}

const buildPublicConfig =
  typeof __PUBLIC_APP_CONFIG__ !== 'undefined' ? __PUBLIC_APP_CONFIG__ : undefined;

let runtimeSupabaseUrl = (buildPublicConfig?.supabaseUrl || '').trim();
let runtimeSupabaseAnonKey = (buildPublicConfig?.supabaseAnonKey || '').trim();
let runtimeConfigPromise: Promise<RuntimePublicConfig> | null = null;
let cachedRuntimeConfig: RuntimePublicConfig | null = null;

const isPlaceholder = (v: string) =>
  !v || v.includes('VOTRE-PROJET') || v.includes('VOTRE_CLE');

export function isSupabaseClientConfigured(): boolean {
  return !isPlaceholder(runtimeSupabaseUrl) && !isPlaceholder(runtimeSupabaseAnonKey);
}

const memoryAuthStorage = new Map<string, string>();

const inMemoryAuthStorage = {
  getItem: (key: string): string | null => memoryAuthStorage.get(key) ?? null,
  setItem: (key: string, value: string): void => {
    memoryAuthStorage.set(key, value);
  },
  removeItem: (key: string): void => {
    memoryAuthStorage.delete(key);
  },
};

function clearLegacyLocalAuthTokens(): void {
  if (typeof window === 'undefined') return;
  try {
    const keysToRemove: string[] = [];
    for (let i = 0; i < window.localStorage.length; i += 1) {
      const k = window.localStorage.key(i);
      if (k && k.startsWith('sb-') && k.endsWith('-auth-token')) {
        keysToRemove.push(k);
      }
    }
    for (const k of keysToRemove) {
      window.localStorage.removeItem(k);
    }
  } catch {
    // Ignore storage access error
  }
}

let cachedClient: SupabaseClient | null = null;

export async function initRuntimeConfig(forceRefresh = false): Promise<RuntimePublicConfig> {
  if (!forceRefresh && cachedRuntimeConfig) {
    return cachedRuntimeConfig;
  }
  if (!forceRefresh && runtimeConfigPromise) {
    return runtimeConfigPromise;
  }

  runtimeConfigPromise = fetch('/api/config/status')
    .then((res) => res.json() as Promise<RuntimePublicConfig>)
    .then((data) => {
      if (data.appName && data.appName.trim()) {
        APP_CONFIG.appName = data.appName.trim();
      }
      const nextUrl = (data.supabaseUrl || '').trim();
      const nextAnonKey = (data.supabaseAnonKey || '').trim();
      if (nextUrl && nextAnonKey && (nextUrl !== runtimeSupabaseUrl || nextAnonKey !== runtimeSupabaseAnonKey)) {
        runtimeSupabaseUrl = nextUrl;
        runtimeSupabaseAnonKey = nextAnonKey;
        cachedClient = null;
      }
      cachedRuntimeConfig = data;
      return data;
    })
    .catch(() => {
      const fallback: RuntimePublicConfig = {
        supabaseConfigured: isSupabaseClientConfigured(),
        hasServiceRole: false,
        appName: APP_CONFIG.appName,
        singleUserMode: true,
        hasPrimaryUser: true,
      };
      cachedRuntimeConfig = fallback;
      return fallback;
    })
    .finally(() => {
      runtimeConfigPromise = null;
    });

  return runtimeConfigPromise;
}

export function getCachedRuntimeConfig(): RuntimePublicConfig | null {
  return cachedRuntimeConfig;
}

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseClientConfigured()) {
    return null;
  }
  if (!cachedClient) {
    clearLegacyLocalAuthTokens();
    cachedClient = createClient(runtimeSupabaseUrl, runtimeSupabaseAnonKey, {
      auth: {
        persistSession: true,
        storage: inMemoryAuthStorage,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}

export interface LocalDeviceIdentity {
  deviceFingerprint: string;
  deviceName: string;
  deviceType: 'desktop' | 'mobile' | 'tablet';
}

const DEVICE_STORAGE_KEY = 'cb_device_fingerprint_v1';

export function getOrCreateDeviceIdentity(): LocalDeviceIdentity {
  let fingerprint = '';
  try {
    fingerprint = localStorage.getItem(DEVICE_STORAGE_KEY) || '';
    if (!fingerprint) {
      fingerprint =
        typeof crypto !== 'undefined' && crypto.randomUUID
          ? crypto.randomUUID()
          : `dev-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(DEVICE_STORAGE_KEY, fingerprint);
    }
  } catch {
    fingerprint = `ephemeral-${Date.now()}`;
  }

  const ua = typeof navigator !== 'undefined' ? navigator.userAgent : '';
  const isMobile = /iPhone|Android.*Mobile|Windows Phone/i.test(ua);
  const isTablet = /iPad|Android(?!.*Mobile)|Tablet/i.test(ua);
  const deviceType: 'desktop' | 'mobile' | 'tablet' = isMobile
    ? 'mobile'
    : isTablet
      ? 'tablet'
      : 'desktop';

  let osLabel = 'Poste de travail';
  if (/Mac OS X|Macintosh/i.test(ua)) osLabel = 'macOS';
  else if (/Windows/i.test(ua)) osLabel = 'Windows';
  else if (/iPhone/i.test(ua)) osLabel = 'iPhone';
  else if (/iPad/i.test(ua)) osLabel = 'iPad';
  else if (/Android/i.test(ua)) osLabel = 'Android';
  else if (/Linux/i.test(ua)) osLabel = 'Linux';

  let browserLabel = 'Navigateur';
  if (/Edg\//i.test(ua)) browserLabel = 'Edge';
  else if (/Chrome\//i.test(ua)) browserLabel = 'Chrome';
  else if (/Firefox\//i.test(ua)) browserLabel = 'Firefox';
  else if (/Safari\//i.test(ua)) browserLabel = 'Safari';

  return {
    deviceFingerprint: fingerprint,
    deviceName: `${browserLabel} sur ${osLabel}`,
    deviceType,
  };
}
