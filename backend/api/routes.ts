import express from 'express';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  type AuthenticatedRequest,
  createSupabaseAdminClient,
  createSupabaseUserClient,
  getPrimaryUserInfo,
  getSupabaseConfigStatus,
  invalidatePrimaryUserCache,
  requireSupabaseAuth,
  signInPrimaryUserWithPassword,
  verifyUserPassword,
} from '../auth/supabaseServer.ts';
import { browserManager, type PersistedTabState } from '../browser/browserManager.ts';
import {
  calculateDirectorySize,
  createChromeSubProfile,
  createEncryptedProfileBackup,
  deleteChromeSubProfile,
  deleteUserStorage,
  ensureUserStorageDirectories,
  getUserStoragePaths,
  loadChromeProfilesRegistry,
  restoreEncryptedProfileBackup,
  updateChromeSubProfile,
  verifyProfileIntegrity,
} from '../storage/profileStorage.ts';
import { resolveInsideUserDir } from '../common/pathSafety.ts';
import { validatePublicNavigationUrl } from '../common/ssrf.ts';

// Mémorise le dernier jeton utilisateur valide pour les synchronisations en arrière-plan (si pas de service_role)
const userTokenCache = new Map<string, string>();

export function registerUserToken(userId: string, token: string): void {
  userTokenCache.set(userId, token);
}

function getDbForBackground(userId: string): SupabaseClient | null {
  const admin = createSupabaseAdminClient();
  if (admin) return admin;
  const tok = userTokenCache.get(userId);
  if (tok) return createSupabaseUserClient(tok);
  return null;
}

async function getBrowserProfileRow(supabase: SupabaseClient, userId: string) {
  const { data } = await supabase
    .from('browser_profiles')
    .select('*')
    .eq('user_id', userId)
    .maybeSingle();
  return data;
}

export function initBrowserPersistenceHooks(): void {
  browserManager.setHooks({
    onTabsChanged: async (userId: string, tabs: PersistedTabState[]) => {
      const db = getDbForBackground(userId);
      if (!db) return;
      const bp = await getBrowserProfileRow(db, userId);
      if (!bp) return;

      // Remplace proprement la liste des onglets persistés pour ce profil
      await db.from('browser_tabs').delete().eq('user_id', userId);
      if (tabs.length > 0) {
        await db.from('browser_tabs').insert(
          tabs.map((t, index) => ({
            id: t.id,
            user_id: userId,
            browser_profile_id: bp.id,
            url: t.url || 'about:blank',
            title: t.title || 'Nouvel onglet',
            favicon_url: t.faviconUrl,
            is_active: t.isActive,
            position: index,
          }))
        );
      }
    },

    onHistoryVisit: async (userId: string, entry) => {
      const db = getDbForBackground(userId);
      if (!db) return;
      const { data: settings } = await db
        .from('browser_settings')
        .select('record_history')
        .eq('user_id', userId)
        .maybeSingle();
      if (settings && settings.record_history === false) {
        return;
      }
      const bp = await getBrowserProfileRow(db, userId);
      if (!bp) return;

      await db.from('browsing_history').insert({
        user_id: userId,
        browser_profile_id: bp.id,
        url: entry.url,
        title: entry.title || entry.url,
        favicon_url: entry.faviconUrl,
        visited_at: new Date().toISOString(),
      });
    },

    onDownloadEvent: async (userId: string, dl) => {
      const db = getDbForBackground(userId);
      if (!db) return;
      const bp = await getBrowserProfileRow(db, userId);
      if (!bp) return;

      await db.from('downloads').upsert({
        id: dl.id,
        user_id: userId,
        browser_profile_id: bp.id,
        file_name: dl.fileName,
        relative_path: dl.relativePath,
        source_url: dl.sourceUrl,
        mime_type: dl.mimeType,
        size_bytes: dl.sizeBytes,
        received_bytes: dl.receivedBytes,
        status: dl.status,
      });
    },

    onStatusChanged: async (userId: string, status, controllerDeviceId) => {
      const db = getDbForBackground(userId);
      if (!db) return;
      const paths = getUserStoragePaths(userId);
      const storageUsedBytes = await calculateDirectorySize(paths.root).catch(() => 0);

      await db
        .from('browser_profiles')
        .update({
          status,
          storage_used_bytes: storageUsedBytes,
          last_accessed_at: new Date().toISOString(),
        })
        .eq('user_id', userId);

      await db
        .from('browser_sessions')
        .update({
          status: status === 'running' ? 'active' : 'stopped',
          controller_device_id: controllerDeviceId,
          last_activity_at: new Date().toISOString(),
        })
        .eq('user_id', userId);
    },
  });
}

export function createApiRouter(): express.Router {
  const router = express.Router();

  const authAttemptMap = new Map<string, number[]>();
  const AUTH_WINDOW_MS = 15 * 60 * 1000;
  const AUTH_MAX_ATTEMPTS = 10;

  function checkAndRecordAuthRateLimit(ip: string, recordFailure: boolean): boolean {
    const now = Date.now();
    const key = ip || 'unknown';
    const existing = (authAttemptMap.get(key) || []).filter((ts) => now - ts < AUTH_WINDOW_MS);
    if (existing.length >= AUTH_MAX_ATTEMPTS) {
      authAttemptMap.set(key, existing);
      return false;
    }
    if (recordFailure) {
      existing.push(now);
      authAttemptMap.set(key, existing);
    } else if (existing.length > 0) {
      authAttemptMap.set(key, existing);
    } else {
      authAttemptMap.delete(key);
    }
    return true;
  }

  // Routes publiques de diagnostic (aucun secret ni donnée personnelle exposé)
  router.get('/health', (_req, res) => {
    res.json({ ok: true, service: 'cloud-browser-api', timestamp: new Date().toISOString() });
  });

  router.get('/config/status', async (_req, res) => {
    const cfg = getSupabaseConfigStatus();
    const primary = cfg.configured && cfg.hasServiceRole ? await getPrimaryUserInfo().catch(() => null) : null;
    res.json({
      supabaseConfigured: cfg.configured,
      hasServiceRole: cfg.hasServiceRole,
      appName: (process.env.APP_NAME || process.env.VITE_APP_NAME || 'Cloud Browser').trim(),
      supabaseUrl: cfg.configured ? cfg.url : '',
      supabaseAnonKey: cfg.configured ? cfg.anonKey : '',
      singleUserMode: true,
      hasPrimaryUser: Boolean(primary),
    });
  });

  // Connexion directe par le mot de passe de l'utilisateur principal unique
  router.post('/auth/primary-login', async (req, res) => {
    try {
      const clientIp = req.ip || req.socket.remoteAddress || 'unknown';
      if (!checkAndRecordAuthRateLimit(clientIp, false)) {
        res.status(429).json({
          error: 'Trop de tentatives de déverrouillage. Réessayez dans quelques minutes.',
        });
        return;
      }

      const { password, email } = (req.body || {}) as { password?: unknown; email?: unknown };
      if (typeof password !== 'string' || password.length === 0 || password.length > 512) {
        res.status(400).json({ error: 'Veuillez saisir le mot de passe principal.' });
        return;
      }
      if (email !== undefined && typeof email !== 'string') {
        res.status(400).json({ error: 'Format d’e-mail invalide.' });
        return;
      }

      const result = await signInPrimaryUserWithPassword(
        password,
        typeof email === 'string' && email.trim() ? email.trim() : undefined
      );

      if (!result.ok) {
        if (result.code === 'NOT_CONFIGURED') {
          res.status(503).json({
            error: 'Configuration Supabase requise sur le serveur.',
            code: 'SUPABASE_NOT_CONFIGURED',
          });
          return;
        }
        if (result.code === 'NO_PRIMARY_USER') {
          res.status(404).json({
            error: 'Aucun utilisateur principal n’est encore configuré.',
            code: 'NO_PRIMARY_USER',
          });
          return;
        }
        checkAndRecordAuthRateLimit(clientIp, true);
        res.status(401).json({ error: 'Mot de passe principal incorrect.' });
        return;
      }

      authAttemptMap.delete(clientIp);
      res.json({
        session: {
          access_token: result.session.access_token,
          refresh_token: result.session.refresh_token,
        },
        user: {
          id: result.user.id,
          full_name: result.primary.fullName,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur de connexion.' });
    }
  });

  // Initialisation unique du seul utilisateur principal (verrouillée dès qu'un utilisateur existe)
  router.post('/auth/register-primary', async (req, res) => {
    try {
      const cfg = getSupabaseConfigStatus();
      if (!cfg.configured) {
        res.status(503).json({
          error: 'Configuration Supabase requise sur le serveur.',
          code: 'SUPABASE_NOT_CONFIGURED',
        });
        return;
      }

      const existing = await getPrimaryUserInfo(true);
      if (existing) {
        res.status(403).json({
          error: 'Un utilisateur principal existe déjà. La création de nouveaux comptes est désactivée.',
          code: 'PRIMARY_USER_EXISTS',
        });
        return;
      }

      const admin = createSupabaseAdminClient();
      if (!admin) {
        res.status(503).json({
          error: 'Clé serveur Supabase requise pour initialiser le compte principal.',
        });
        return;
      }

      const { fullName, email, password } = (req.body || {}) as {
        fullName?: unknown;
        email?: unknown;
        password?: unknown;
      };
      if (typeof fullName !== 'string' || !fullName.trim()) {
        res.status(400).json({ error: 'Veuillez saisir votre nom complet.' });
        return;
      }
      if (typeof email !== 'string' || !email.includes('@')) {
        res.status(400).json({ error: 'Adresse e-mail invalide.' });
        return;
      }
      if (typeof password !== 'string' || password.length < 8 || password.length > 512) {
        res.status(400).json({ error: 'Le mot de passe doit contenir au moins 8 caractères.' });
        return;
      }

      const { data: created, error: createErr } = await admin.auth.admin.createUser({
        email: email.trim(),
        password,
        email_confirm: true,
        user_metadata: { full_name: fullName.trim() },
      });
      if (createErr || !created.user) {
        res.status(400).json({ error: createErr?.message || 'Impossible de créer le compte principal.' });
        return;
      }

      invalidatePrimaryUserCache();
      const login = await signInPrimaryUserWithPassword(password);
      if (!login.ok) {
        res.status(201).json({ ok: true, requiresLogin: true });
        return;
      }

      res.status(201).json({
        session: {
          access_token: login.session.access_token,
          refresh_token: login.session.refresh_token,
        },
        user: {
          id: login.user.id,
          full_name: login.primary.fullName,
        },
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur d’initialisation.' });
    }
  });

  // Toutes les routes suivantes exigent un JWT Supabase valide de l'utilisateur principal
  router.use(requireSupabaseAuth);

  router.use((req: AuthenticatedRequest, _res, next) => {
    if (req.user && req.accessToken) {
      registerUserToken(req.user.id, req.accessToken);
    }
    next();
  });

  // 1. Bootstrap post-connexion : garantit 1 seul browser_profile par utilisateur
  router.post('/bootstrap', async (req: AuthenticatedRequest, res) => {
    try {
      const user = req.user!;
      const supabase = req.supabase!;
      const {
        fullName,
        deviceFingerprint = 'web-default',
        deviceName = 'Navigateur Web',
        deviceType = 'desktop',
      } = (req.body || {}) as {
        fullName?: string;
        deviceFingerprint?: string;
        deviceName?: string;
        deviceType?: 'desktop' | 'mobile' | 'tablet';
      };

      const resolvedFullName =
        fullName?.trim() ||
        (typeof user.user_metadata?.full_name === 'string' ? user.user_metadata.full_name : '') ||
        user.email?.split('@')[0] ||
        'Utilisateur';

      await supabase.from('profiles').upsert({
        id: user.id,
        email: user.email || '',
        full_name: resolvedFullName,
      });

      // Vérifier l'unique profil navigateur (contrainte UNIQUE user_id)
      let bp = await getBrowserProfileRow(supabase, user.id);
      if (!bp) {
        const profileDirName = `user-${user.id}`;
        const { data: inserted, error: bpError } = await supabase
          .from('browser_profiles')
          .insert({
            user_id: user.id,
            profile_dir_name: profileDirName,
            status: 'stopped',
            last_accessed_at: new Date().toISOString(),
          })
          .select('*')
          .single();

        if (bpError) {
          // Gestion idempotente si deux requêtes parallèles ont tenté la création
          bp = await getBrowserProfileRow(supabase, user.id);
        } else {
          bp = inserted;
        }
      }

      if (!bp) {
        res.status(500).json({ error: 'Impossible de créer ou charger le profil navigateur.' });
        return;
      }

      // Créer les paramètres par défaut si absents
      const { data: existingSettings } = await supabase
        .from('browser_settings')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (!existingSettings) {
        await supabase.from('browser_settings').insert({
          user_id: user.id,
          homepage_url: 'https://www.google.com',
          search_engine: 'google',
          record_history: true,
          cookie_policy: 'standard',
          max_download_size_mb: Number(process.env.MAX_DOWNLOAD_SIZE_MB || 250),
        });
      }

      // Enregistrer ou actualiser l'appareil courant
      const validType = ['desktop', 'mobile', 'tablet'].includes(deviceType) ? deviceType : 'desktop';
      const { data: device } = await supabase
        .from('devices')
        .upsert(
          {
            user_id: user.id,
            device_fingerprint: String(deviceFingerprint).slice(0, 128),
            device_name: String(deviceName).slice(0, 120),
            device_type: validType,
            user_agent: String(req.headers['user-agent'] || '').slice(0, 255),
            is_revoked: false,
            last_seen_at: new Date().toISOString(),
          },
          { onConflict: 'user_id,device_fingerprint' }
        )
        .select('*')
        .single();

      // Vérifier l'existence de la session
      const { data: existingSession } = await supabase
        .from('browser_sessions')
        .select('*')
        .eq('user_id', user.id)
        .maybeSingle();

      if (!existingSession) {
        await supabase.from('browser_sessions').insert({
          user_id: user.id,
          browser_profile_id: bp.id,
          controller_device_id: device?.id ?? null,
          status: browserManager.isRunning(user.id) ? 'active' : 'stopped',
        });
      }

      const integrity = await verifyProfileIntegrity(user.id);
      await supabase
        .from('browser_profiles')
        .update({
          storage_used_bytes: integrity.storageUsedBytes,
          status: browserManager.isRunning(user.id) ? 'running' : 'stopped',
        })
        .eq('user_id', user.id);

      const { data: profile } = await supabase.from('profiles').select('*').eq('id', user.id).single();
      const { data: settings } = await supabase
        .from('browser_settings')
        .select('*')
        .eq('user_id', user.id)
        .single();

      res.json({
        profile,
        browserProfile: {
          ...bp,
          storage_used_bytes: integrity.storageUsedBytes,
          status: browserManager.isRunning(user.id) ? 'running' : 'stopped',
        },
        settings,
        device,
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur bootstrap.';
      res.status(500).json({ error: msg });
    }
  });

  // 2. Dashboard métriques
  router.get('/dashboard', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const supabase = req.supabase!;
      const paths = await ensureUserStorageDirectories(userId);
      const storageUsedBytes = await calculateDirectorySize(paths.root);
      const live = browserManager.getStatus(userId);

      const [
        { data: bp },
        { count: tabsCount },
        { count: bookmarksCount },
        { count: historyCount },
        { count: downloadsCount },
        { data: session },
        { data: devices },
      ] = await Promise.all([
        supabase.from('browser_profiles').select('*').eq('user_id', userId).maybeSingle(),
        supabase.from('browser_tabs').select('*', { count: 'exact', head: true }).eq('user_id', userId),
        supabase.from('bookmarks').select('*', { count: 'exact', head: true }).eq('user_id', userId),
        supabase.from('browsing_history').select('*', { count: 'exact', head: true }).eq('user_id', userId),
        supabase.from('downloads').select('*', { count: 'exact', head: true }).eq('user_id', userId),
        supabase.from('browser_sessions').select('*').eq('user_id', userId).maybeSingle(),
        supabase.from('devices').select('*').eq('user_id', userId).eq('is_revoked', false),
      ]);

      res.json({
        status: live.status,
        lastAccessedAt: bp?.last_accessed_at ?? null,
        openTabsCount: live.status === 'running' ? live.tabs.length : tabsCount || 0,
        bookmarksCount: bookmarksCount || 0,
        recentHistoryCount: historyCount || 0,
        downloadsCount: downloadsCount || 0,
        storageUsedBytes,
        storageQuotaBytes: Number(process.env.MAX_PROFILE_STORAGE_MB || 2048) * 1024 * 1024,
        controllerDeviceId: live.controllerDeviceId || session?.controller_device_id || null,
        connectedDevices: live.connectedDevices,
        registeredDevicesCount: devices?.length || 0,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur dashboard.' });
    }
  });

  // 3. Cycle de vie du navigateur Chromium
  router.get('/browser/status', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const supabase = req.supabase!;
    const live = browserManager.getStatus(userId);
    if (live.status === 'running') {
      res.json(live);
      return;
    }
    const { data: savedTabs } = await supabase
      .from('browser_tabs')
      .select('*')
      .eq('user_id', userId)
      .order('position', { ascending: true });
    res.json({
      ...live,
      tabs: (savedTabs || []).map((t) => ({
        id: t.id,
        url: t.url,
        title: t.title,
        faviconUrl: t.favicon_url,
        isActive: t.is_active,
        isLoading: false,
        canGoBack: false,
        canGoForward: false,
      })),
    });
  });

  router.post('/browser/start', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const supabase = req.supabase!;
      const { deviceId } = (req.body || {}) as { deviceId?: string };

      if (deviceId) {
        const { data: dev } = await supabase
          .from('devices')
          .select('is_revoked')
          .eq('id', deviceId)
          .eq('user_id', userId)
          .maybeSingle();
        if (dev?.is_revoked) {
          res.status(403).json({ error: 'Cet appareil a été révoqué.' });
          return;
        }
      }

      const [{ data: settings }, { data: savedTabs }] = await Promise.all([
        supabase.from('browser_settings').select('*').eq('user_id', userId).maybeSingle(),
        supabase
          .from('browser_tabs')
          .select('*')
          .eq('user_id', userId)
          .order('position', { ascending: true }),
      ]);

      await browserManager.ensureStarted(userId, {
        homepageUrl: settings?.homepage_url || 'https://www.google.com',
        initialTabs: (savedTabs || []).map((t) => ({
          id: t.id,
          url: t.url,
          isActive: t.is_active,
        })),
        maxDownloadSizeMb: settings?.max_download_size_mb || 250,
        controllerDeviceId: deviceId ?? null,
      });

      res.json(browserManager.getStatus(userId));
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Échec du démarrage Chromium.' });
    }
  });

  router.post('/browser/stop', async (req: AuthenticatedRequest, res) => {
    try {
      await browserManager.stop(req.user!.id);
      res.json({ ok: true, status: 'stopped' });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur arrêt navigateur.' });
    }
  });

  router.post('/browser/navigate', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const { url, tabId, deviceId } = (req.body || {}) as {
        url?: string;
        tabId?: string;
        deviceId?: string;
      };
      if (!url) {
        res.status(400).json({ error: 'URL manquante.' });
        return;
      }
      if (deviceId && browserManager.isRunning(userId) && !browserManager.isController(userId, deviceId)) {
        res.status(403).json({ error: 'Un autre appareil détient le contrôle. Cliquez sur Prendre le contrôle.' });
        return;
      }
      const result = await browserManager.navigate(userId, url, tabId);
      if (!result.ok) {
        res.status(400).json({ error: result.error });
        return;
      }
      res.json(result);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur de navigation.' });
    }
  });

  router.post('/browser/tabs', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const { url } = (req.body || {}) as { url?: string };
      const check = url ? await validatePublicNavigationUrl(url) : { allowed: true, normalizedUrl: 'https://www.google.com' };
      if (!check.allowed) {
        res.status(400).json({ error: check.reason });
        return;
      }
      const tab = await browserManager.createTab(userId, check.normalizedUrl);
      res.json({ tab, status: browserManager.getStatus(userId) });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur création onglet.' });
    }
  });

  router.post('/browser/tabs/:tabId/activate', async (req: AuthenticatedRequest, res) => {
    await browserManager.activateTab(req.user!.id, String(req.params.tabId));
    res.json(browserManager.getStatus(req.user!.id));
  });

  router.delete('/browser/tabs/:tabId', async (req: AuthenticatedRequest, res) => {
    await browserManager.closeTab(req.user!.id, String(req.params.tabId));
    res.json(browserManager.getStatus(req.user!.id));
  });

  router.post('/browser/back', async (req: AuthenticatedRequest, res) => {
    await browserManager.goBack(req.user!.id);
    res.json({ ok: true });
  });

  router.post('/browser/forward', async (req: AuthenticatedRequest, res) => {
    await browserManager.goForward(req.user!.id);
    res.json({ ok: true });
  });

  router.post('/browser/reload', async (req: AuthenticatedRequest, res) => {
    await browserManager.reload(req.user!.id);
    res.json({ ok: true });
  });

  router.post('/browser/claim-control', async (req: AuthenticatedRequest, res) => {
    const { deviceId } = (req.body || {}) as { deviceId?: string };
    if (!deviceId) {
      res.status(400).json({ error: 'Identifiant appareil manquant.' });
      return;
    }
    await browserManager.claimControl(req.user!.id, deviceId);
    res.json(browserManager.getStatus(req.user!.id));
  });

  router.post('/browser/clear-cookies', async (req: AuthenticatedRequest, res) => {
    const { password } = (req.body || {}) as { password?: string };
    if (!password || typeof password !== 'string') {
      res.status(400).json({ error: 'Veuillez saisir votre mot de passe pour confirmer la suppression des cookies.' });
      return;
    }
    const valid = await verifyUserPassword(req.user!.email || '', password);
    if (!valid) {
      res.status(403).json({ error: 'Mot de passe incorrect. Suppression des cookies annulée.' });
      return;
    }
    await browserManager.clearCookies(req.user!.id);
    res.json({ ok: true });
  });

  // 3b. Gestion des profils Chrome isolés & comptes web (Google, Outlook, Facebook, etc.)
  router.get('/chrome-profiles', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const registry = await loadChromeProfilesRegistry(userId);
      const liveStatus = browserManager.getStatus(userId);
      const activeId = liveStatus.activeProfileId || registry.activeProfileId;

      const profilesWithSize = await Promise.all(
        registry.profiles.map(async (prof) => {
          const paths = getUserStoragePaths(userId, prof.id);
          const storageUsedBytes = await calculateDirectorySize(paths.chromiumProfile);
          return {
            ...prof,
            isActive: prof.id === activeId,
            storageUsedBytes,
          };
        })
      );

      const services = await browserManager.getConnectedServices(userId);
      res.json({
        activeProfileId: activeId,
        browserStatus: liveStatus.status,
        profiles: profilesWithSize,
        services,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur chargement profils.' });
    }
  });

  router.post('/chrome-profiles', async (req: AuthenticatedRequest, res) => {
    try {
      const { name, color } = (req.body || {}) as { name?: string; color?: string };
      const profile = await createChromeSubProfile(req.user!.id, name || '', color);
      res.status(201).json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de créer le profil.' });
    }
  });

  router.patch('/chrome-profiles/:profileId', async (req: AuthenticatedRequest, res) => {
    try {
      const { name, color } = (req.body || {}) as { name?: string; color?: string };
      const profile = await updateChromeSubProfile(
        req.user!.id,
        String(req.params.profileId),
        { name, color }
      );
      res.json({ profile });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Modification impossible.' });
    }
  });

  router.post('/chrome-profiles/:profileId/activate', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const targetId = String(req.params.profileId);
      const { data: settings } = await req.supabase!
        .from('browser_settings')
        .select('homepage_url, max_download_size_mb')
        .eq('user_id', userId)
        .maybeSingle();

      await browserManager.switchProfile(userId, targetId, {
        homepageUrl: settings?.homepage_url || 'https://www.google.com',
        maxDownloadSizeMb: settings?.max_download_size_mb || 250,
      });
      res.json({ ok: true, activeProfileId: targetId, status: browserManager.getStatus(userId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Activation impossible.' });
    }
  });

  router.post('/chrome-profiles/:profileId/clear-cookies', async (req: AuthenticatedRequest, res) => {
    try {
      const { password } = (req.body || {}) as { password?: string };
      if (!password || typeof password !== 'string') {
        res.status(400).json({ error: 'Veuillez saisir votre mot de passe pour confirmer la suppression des cookies.' });
        return;
      }
      const valid = await verifyUserPassword(req.user!.email || '', password);
      if (!valid) {
        res.status(403).json({ error: 'Mot de passe incorrect. Suppression des cookies annulée.' });
        return;
      }
      await browserManager.clearCookies(req.user!.id, String(req.params.profileId));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Erreur nettoyage cookies.' });
    }
  });

  router.get('/chrome-profiles/:profileId/cookies', async (req: AuthenticatedRequest, res) => {
    try {
      const cookies = await browserManager.listCookies(req.user!.id, String(req.params.profileId));
      res.json({ cookies });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible de lire les cookies.' });
    }
  });

  router.post('/chrome-profiles/:profileId/cookies', async (req: AuthenticatedRequest, res) => {
    try {
      const body = req.body as { cookies?: unknown } | Record<string, unknown>;
      const payload =
        body && typeof body === 'object' && 'cookies' in body && body.cookies !== undefined
          ? body.cookies
          : body;
      const addedCount = await browserManager.addCookies(
        req.user!.id,
        String(req.params.profileId),
        payload
      );
      res.status(201).json({ ok: true, addedCount });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Impossible d’ajouter les cookies.' });
    }
  });

  router.delete('/chrome-profiles/:profileId/cookies', async (req: AuthenticatedRequest, res) => {
    try {
      const { password, name, domain, path: cookiePath } = (req.body || {}) as {
        password?: string;
        name?: string;
        domain?: string;
        path?: string;
      };
      if (!password || typeof password !== 'string') {
        res.status(400).json({ error: 'Veuillez saisir votre mot de passe pour supprimer un cookie.' });
        return;
      }
      const valid = await verifyUserPassword(req.user!.email || '', password);
      if (!valid) {
        res.status(403).json({ error: 'Mot de passe incorrect. Suppression annulée.' });
        return;
      }
      await browserManager.removeCookie(req.user!.id, String(req.params.profileId), {
        name: name || '',
        domain,
        path: cookiePath,
      });
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Suppression impossible.' });
    }
  });

  router.delete('/chrome-profiles/:profileId', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const targetId = String(req.params.profileId);
      const live = browserManager.getStatus(userId);
      if (live.status === 'running' && live.activeProfileId === targetId) {
        await browserManager.switchProfile(userId, 'default');
      }
      const registry = await deleteChromeSubProfile(userId, targetId);
      res.json({ ok: true, activeProfileId: registry.activeProfileId });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Suppression impossible.' });
    }
  });

  // 4. Historique de navigation
  router.get('/history', async (req: AuthenticatedRequest, res) => {
    const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
    let query = req.supabase!
      .from('browsing_history')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('visited_at', { ascending: false })
      .limit(300);

    if (q) {
      query = query.or(`title.ilike.%${q}%,url.ilike.%${q}%`);
    }
    const { data, error } = await query;
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ items: data || [] });
  });

  router.delete('/history/:id', async (req: AuthenticatedRequest, res) => {
    const { error } = await req.supabase!
      .from('browsing_history')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/history', async (req: AuthenticatedRequest, res) => {
    const period = typeof req.query.period === 'string' ? req.query.period : 'all';
    let query = req.supabase!.from('browsing_history').delete().eq('user_id', req.user!.id);

    const now = new Date();
    if (period === 'today') {
      const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()).toISOString();
      query = query.gte('visited_at', start);
    } else if (period === 'week') {
      const weekAgo = new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000).toISOString();
      query = query.gte('visited_at', weekAgo);
    }

    const { error } = await query;
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
  });

  // 5. Favoris et dossiers
  router.get('/bookmarks', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const [{ data: folders, error: fErr }, { data: bookmarks, error: bErr }] = await Promise.all([
      req.supabase!.from('bookmark_folders').select('*').eq('user_id', userId).order('position'),
      req.supabase!.from('bookmarks').select('*').eq('user_id', userId).order('position'),
    ]);
    if (fErr || bErr) {
      res.status(500).json({ error: fErr?.message || bErr?.message });
      return;
    }
    res.json({ folders: folders || [], bookmarks: bookmarks || [] });
  });

  router.post('/bookmark-folders', async (req: AuthenticatedRequest, res) => {
    const { name, parentId } = (req.body || {}) as { name?: string; parentId?: string | null };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Nom de dossier requis.' });
      return;
    }
    const { data, error } = await req.supabase!
      .from('bookmark_folders')
      .insert({
        user_id: req.user!.id,
        name: name.trim(),
        parent_id: parentId || null,
      })
      .select('*')
      .single();
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ folder: data });
  });

  router.patch('/bookmark-folders/:id', async (req: AuthenticatedRequest, res) => {
    const { name } = (req.body || {}) as { name?: string };
    if (!name?.trim()) {
      res.status(400).json({ error: 'Nom requis.' });
      return;
    }
    const { data, error } = await req.supabase!
      .from('bookmark_folders')
      .update({ name: name.trim() })
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id)
      .select('*')
      .single();
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ folder: data });
  });

  router.delete('/bookmark-folders/:id', async (req: AuthenticatedRequest, res) => {
    const { error } = await req.supabase!
      .from('bookmark_folders')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
  });

  router.post('/bookmarks', async (req: AuthenticatedRequest, res) => {
    const { title, url, folderId, faviconUrl } = (req.body || {}) as {
      title?: string;
      url?: string;
      folderId?: string | null;
      faviconUrl?: string | null;
    };
    if (!url?.trim()) {
      res.status(400).json({ error: 'URL requise.' });
      return;
    }
    const check = await validatePublicNavigationUrl(url, { skipDnsLookup: true });
    if (!check.allowed || !check.normalizedUrl) {
      res.status(400).json({ error: check.reason || 'URL invalide.' });
      return;
    }
    const { data, error } = await req.supabase!
      .from('bookmarks')
      .insert({
        user_id: req.user!.id,
        title: title?.trim() || check.normalizedUrl,
        url: check.normalizedUrl,
        folder_id: folderId || null,
        favicon_url: faviconUrl || `${new URL(check.normalizedUrl).origin}/favicon.ico`,
      })
      .select('*')
      .single();
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ bookmark: data });
  });

  router.patch('/bookmarks/:id', async (req: AuthenticatedRequest, res) => {
    const { title, url, folderId } = (req.body || {}) as {
      title?: string;
      url?: string;
      folderId?: string | null;
    };
    const updates: Record<string, unknown> = {};
    if (title !== undefined) updates.title = title.trim();
    if (folderId !== undefined) updates.folder_id = folderId;
    if (url !== undefined) {
      const check = await validatePublicNavigationUrl(url, { skipDnsLookup: true });
      if (!check.allowed || !check.normalizedUrl) {
        res.status(400).json({ error: check.reason || 'URL invalide.' });
        return;
      }
      updates.url = check.normalizedUrl;
    }

    const { data, error } = await req.supabase!
      .from('bookmarks')
      .update(updates)
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id)
      .select('*')
      .single();
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ bookmark: data });
  });

  router.delete('/bookmarks/:id', async (req: AuthenticatedRequest, res) => {
    const { error } = await req.supabase!
      .from('bookmarks')
      .delete()
      .eq('id', req.params.id)
      .eq('user_id', req.user!.id);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
  });

  router.delete('/bookmarks', async (req: AuthenticatedRequest, res) => {
    const { error } = await req.supabase!
      .from('bookmarks')
      .delete()
      .eq('user_id', req.user!.id);
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
  });

  // 6. Téléchargements
  router.get('/downloads', async (req: AuthenticatedRequest, res) => {
    const { data, error } = await req.supabase!
      .from('downloads')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ items: data || [] });
  });

  router.get('/downloads/:id/file', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const { data: dl } = await req.supabase!
      .from('downloads')
      .select('*')
      .eq('id', req.params.id)
      .eq('user_id', userId)
      .maybeSingle();

    if (!dl) {
      res.status(404).json({ error: 'Fichier introuvable ou accès refusé.' });
      return;
    }

    const fullPath = resolveInsideUserDir(userId, dl.relative_path);
    if (!fsSync.existsSync(fullPath)) {
      res.status(404).json({ error: 'Fichier absent du stockage.' });
      return;
    }

    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.download(fullPath, path.basename(dl.file_name));
  });

  router.delete('/downloads/:id', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const { data: dl } = await req.supabase!
      .from('downloads')
      .select('*')
      .eq('id', req.params.id)
      .eq('user_id', userId)
      .maybeSingle();

    if (!dl) {
      res.status(404).json({ error: 'Téléchargement introuvable.' });
      return;
    }

    try {
      const fullPath = resolveInsideUserDir(userId, dl.relative_path);
      await fs.rm(fullPath, { force: true });
    } catch {
      // Ignore si déjà absent
    }

    await req.supabase!.from('downloads').delete().eq('id', req.params.id).eq('user_id', userId);
    res.json({ ok: true });
  });

  // 7. Appareils
  router.get('/devices', async (req: AuthenticatedRequest, res) => {
    const { data, error } = await req.supabase!
      .from('devices')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('last_seen_at', { ascending: false });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ devices: data || [] });
  });

  router.post('/devices/:id/revoke', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const deviceId = String(req.params.id);
    const { error } = await req.supabase!
      .from('devices')
      .update({ is_revoked: true })
      .eq('id', deviceId)
      .eq('user_id', userId);

    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ ok: true });
  });

  // 8. Paramètres et profil
  router.get('/settings', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const [{ data: profile }, { data: settings }] = await Promise.all([
      req.supabase!.from('profiles').select('*').eq('id', userId).maybeSingle(),
      req.supabase!.from('browser_settings').select('*').eq('user_id', userId).maybeSingle(),
    ]);
    res.json({ profile, settings });
  });

  router.patch('/settings', async (req: AuthenticatedRequest, res) => {
    const userId = req.user!.id;
    const {
      fullName,
      homepageUrl,
      searchEngine,
      recordHistory,
      cookiePolicy,
      maxDownloadSizeMb,
    } = (req.body || {}) as {
      fullName?: string;
      homepageUrl?: string;
      searchEngine?: string;
      recordHistory?: boolean;
      cookiePolicy?: string;
      maxDownloadSizeMb?: number;
    };

    if (fullName !== undefined) {
      await req.supabase!
        .from('profiles')
        .update({ full_name: fullName.trim() })
        .eq('id', userId);
    }

    const settingsUpdates: Record<string, unknown> = {};
    if (homepageUrl !== undefined) {
      const check = await validatePublicNavigationUrl(homepageUrl, { skipDnsLookup: true });
      if (!check.allowed || !check.normalizedUrl) {
        res.status(400).json({ error: check.reason || 'Page d’accueil invalide.' });
        return;
      }
      settingsUpdates.homepage_url = check.normalizedUrl;
    }
    if (searchEngine && ['google', 'duckduckgo', 'qwant', 'bing'].includes(searchEngine)) {
      settingsUpdates.search_engine = searchEngine;
    }
    if (typeof recordHistory === 'boolean') {
      settingsUpdates.record_history = recordHistory;
    }
    if (cookiePolicy && ['standard', 'block_third_party'].includes(cookiePolicy)) {
      settingsUpdates.cookie_policy = cookiePolicy;
    }
    if (typeof maxDownloadSizeMb === 'number' && maxDownloadSizeMb >= 10 && maxDownloadSizeMb <= 2048) {
      settingsUpdates.max_download_size_mb = Math.round(maxDownloadSizeMb);
    }

    if (Object.keys(settingsUpdates).length > 0) {
      await req.supabase!
        .from('browser_settings')
        .update(settingsUpdates)
        .eq('user_id', userId);
    }

    const [{ data: profile }, { data: settings }] = await Promise.all([
      req.supabase!.from('profiles').select('*').eq('id', userId).maybeSingle(),
      req.supabase!.from('browser_settings').select('*').eq('user_id', userId).maybeSingle(),
    ]);
    res.json({ profile, settings });
  });

  // 9. Sauvegardes chiffrées
  router.get('/backups', async (req: AuthenticatedRequest, res) => {
    const { data, error } = await req.supabase!
      .from('storage_backups')
      .select('*')
      .eq('user_id', req.user!.id)
      .order('created_at', { ascending: false });
    if (error) {
      res.status(500).json({ error: error.message });
      return;
    }
    res.json({ backups: data || [] });
  });

  router.post('/backups', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const bp = await getBrowserProfileRow(req.supabase!, userId);
      if (!bp) {
        res.status(404).json({ error: 'Profil introuvable.' });
        return;
      }
      const backup = await createEncryptedProfileBackup(userId);
      const { data, error } = await req.supabase!
        .from('storage_backups')
        .insert({
          user_id: userId,
          browser_profile_id: bp.id,
          backup_file_name: backup.fileName,
          checksum_sha256: backup.checksumSha256,
          size_bytes: backup.sizeBytes,
          status: 'completed',
        })
        .select('*')
        .single();

      if (error) {
        res.status(500).json({ error: error.message });
        return;
      }
      await req.supabase!
        .from('browser_profiles')
        .update({ last_backup_at: new Date().toISOString() })
        .eq('user_id', userId);

      res.json({ backup: data });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur de sauvegarde.' });
    }
  });

  router.post('/backups/:id/restore', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      const { data: bkp } = await req.supabase!
        .from('storage_backups')
        .select('*')
        .eq('id', req.params.id)
        .eq('user_id', userId)
        .maybeSingle();

      if (!bkp) {
        res.status(404).json({ error: 'Sauvegarde introuvable.' });
        return;
      }

      if (browserManager.isRunning(userId)) {
        await browserManager.stop(userId);
      }
      await restoreEncryptedProfileBackup(userId, bkp.backup_file_name, bkp.checksum_sha256);
      await req.supabase!
        .from('browser_profiles')
        .update({ integrity_status: 'restored' })
        .eq('user_id', userId);

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur de restauration.' });
    }
  });

  // 10. Suppression définitive du profil navigateur ou du compte complet
  router.delete('/profile', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      await browserManager.stop(userId);
      await deleteUserStorage(userId);
      await ensureUserStorageDirectories(userId);

      await Promise.all([
        req.supabase!.from('browser_tabs').delete().eq('user_id', userId),
        req.supabase!.from('downloads').delete().eq('user_id', userId),
        req.supabase!.from('storage_backups').delete().eq('user_id', userId),
        req.supabase!
          .from('browser_profiles')
          .update({ status: 'stopped', storage_used_bytes: 0 })
          .eq('user_id', userId),
      ]);

      res.json({ ok: true });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur suppression profil.' });
    }
  });

  router.delete('/account', async (req: AuthenticatedRequest, res) => {
    try {
      const userId = req.user!.id;
      await browserManager.stop(userId);
      await deleteUserStorage(userId);
      userTokenCache.delete(userId);

      const admin = createSupabaseAdminClient();
      if (admin) {
        // La suppression de auth.users cascade vers toutes les tables liées
        const { error } = await admin.auth.admin.deleteUser(userId);
        if (error) {
          res.status(500).json({ error: error.message });
          return;
        }
        invalidatePrimaryUserCache();
        res.json({ ok: true, authUserDeleted: true });
        return;
      }

      // Si SUPABASE_SERVICE_ROLE_KEY non fournie, supprime toutes les données applicatives du propriétaire
      await Promise.all([
        req.supabase!.from('browsing_history').delete().eq('user_id', userId),
        req.supabase!.from('bookmarks').delete().eq('user_id', userId),
        req.supabase!.from('bookmark_folders').delete().eq('user_id', userId),
        req.supabase!.from('downloads').delete().eq('user_id', userId),
        req.supabase!.from('browser_tabs').delete().eq('user_id', userId),
        req.supabase!.from('storage_backups').delete().eq('user_id', userId),
        req.supabase!.from('browser_sessions').delete().eq('user_id', userId),
        req.supabase!.from('devices').delete().eq('user_id', userId),
        req.supabase!.from('browser_settings').delete().eq('user_id', userId),
        req.supabase!.from('browser_profiles').delete().eq('user_id', userId),
        req.supabase!.from('profiles').delete().eq('id', userId),
      ]);

      res.json({
        ok: true,
        authUserDeleted: false,
        message: 'Données supprimées. Ajoutez SUPABASE_SERVICE_ROLE_KEY pour purger également auth.users.',
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Erreur suppression compte.' });
    }
  });

  return router;
}
