import { createClient, type Session, type SupabaseClient, type User } from '@supabase/supabase-js';
import type { Request, Response, NextFunction } from 'express';

export interface AuthenticatedRequest extends Request {
  user?: User;
  accessToken?: string;
  supabase?: SupabaseClient;
}

export interface PrimaryUserInfo {
  id: string;
  email: string;
  fullName: string | null;
  totalUsers: number;
}

const PRIMARY_USER_CACHE_TTL_MS = 15_000;
let primaryUserCache: { fetchedAt: number; value: PrimaryUserInfo | null } | null = null;

export function invalidatePrimaryUserCache(): void {
  primaryUserCache = null;
}

export function getSupabaseConfigStatus() {
  const url = (process.env.SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const anonKey = (process.env.SUPABASE_ANON_KEY || process.env.VITE_SUPABASE_ANON_KEY || '').trim();
  const serviceRoleKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim();

  const isPlaceholder = (v: string) =>
    !v || v.includes('VOTRE-PROJET') || v.includes('VOTRE_CLE');

  return {
    configured: !isPlaceholder(url) && !isPlaceholder(anonKey),
    hasServiceRole: !isPlaceholder(serviceRoleKey),
    url: isPlaceholder(url) ? '' : url,
    anonKey: isPlaceholder(anonKey) ? '' : anonKey,
    serviceRoleKey: isPlaceholder(serviceRoleKey) ? '' : serviceRoleKey,
  };
}

export function createSupabaseUserClient(accessToken: string): SupabaseClient {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.configured) {
    throw new Error('Supabase n’est pas configuré dans les variables d’environnement.');
  }
  return createClient(cfg.url, cfg.anonKey, {
    global: {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export function createSupabaseAdminClient(): SupabaseClient | null {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.url || !cfg.serviceRoleKey) {
    return null;
  }
  return createClient(cfg.url, cfg.serviceRoleKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
}

export async function getPrimaryUserInfo(forceRefresh = false): Promise<PrimaryUserInfo | null> {
  if (!forceRefresh && primaryUserCache && Date.now() - primaryUserCache.fetchedAt < PRIMARY_USER_CACHE_TTL_MS) {
    return primaryUserCache.value;
  }

  const admin = createSupabaseAdminClient();
  if (!admin) {
    return null;
  }

  const { data, error } = await admin.auth.admin.listUsers({ page: 1, perPage: 50 });
  if (error || !data?.users || data.users.length === 0) {
    primaryUserCache = { fetchedAt: Date.now(), value: null };
    return null;
  }

  const sorted = [...data.users].sort(
    (a, b) => new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
  );
  const primary = sorted[0];
  const value: PrimaryUserInfo = {
    id: primary.id,
    email: primary.email || '',
    fullName:
      typeof primary.user_metadata?.full_name === 'string' && primary.user_metadata.full_name.trim()
        ? primary.user_metadata.full_name.trim()
        : null,
    totalUsers: data.users.length,
  };
  primaryUserCache = { fetchedAt: Date.now(), value };
  return value;
}

export async function isPrimaryUserAllowed(userId: string): Promise<boolean> {
  const primary = await getPrimaryUserInfo();
  if (!primary) {
    return true;
  }
  return primary.id === userId;
}

export async function verifyBearerToken(
  token: string
): Promise<{ user: User; client: SupabaseClient } | null> {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.configured || !token) {
    return null;
  }

  const client = createSupabaseUserClient(token);
  const { data, error } = await client.auth.getUser(token);
  if (error || !data.user) {
    return null;
  }
  return { user: data.user, client };
}

export async function verifyUserPassword(email: string, password: string): Promise<boolean> {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.configured || !email || !password) {
    return false;
  }
  const client = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  return !error && Boolean(data.user);
}

export async function signInPrimaryUserWithPassword(
  password: string,
  expectedEmail?: string
): Promise<
  | { ok: true; session: Session; user: User; primary: PrimaryUserInfo }
  | { ok: false; code: 'NOT_CONFIGURED' | 'NO_PRIMARY_USER' | 'INVALID_CREDENTIALS' }
> {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.configured) {
    return { ok: false, code: 'NOT_CONFIGURED' };
  }

  const primary = await getPrimaryUserInfo();
  if (!primary || !primary.email) {
    return { ok: false, code: 'NO_PRIMARY_USER' };
  }

  if (expectedEmail && expectedEmail.trim().toLowerCase() !== primary.email.toLowerCase()) {
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  const client = createClient(cfg.url, cfg.anonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });
  const { data, error } = await client.auth.signInWithPassword({
    email: primary.email,
    password,
  });

  if (error || !data.session || !data.user || data.user.id !== primary.id) {
    return { ok: false, code: 'INVALID_CREDENTIALS' };
  }

  return { ok: true, session: data.session, user: data.user, primary };
}

export async function requireSupabaseAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const cfg = getSupabaseConfigStatus();
  if (!cfg.configured) {
    res.status(503).json({
      error: 'Configuration Supabase requise sur le serveur.',
      code: 'SUPABASE_NOT_CONFIGURED',
    });
    return;
  }

  const authHeader = req.headers.authorization;
  const queryToken = typeof req.query.token === 'string' ? req.query.token : '';
  const bearerToken = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : queryToken;

  if (!bearerToken) {
    res.status(401).json({ error: 'Authentification requise.' });
    return;
  }

  const verified = await verifyBearerToken(bearerToken);
  if (!verified) {
    res.status(401).json({ error: 'Jeton de session invalide ou expiré.' });
    return;
  }

  const allowed = await isPrimaryUserAllowed(verified.user.id);
  if (!allowed) {
    res.status(403).json({
      error: 'Accès refusé : cette instance est réservée uniquement à l’utilisateur principal.',
      code: 'SINGLE_USER_LOCKED',
    });
    return;
  }

  req.user = verified.user;
  req.accessToken = bearerToken;
  req.supabase = verified.client;
  next();
}

