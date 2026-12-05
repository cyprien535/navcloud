-- ============================================================================
-- Cloud Browser — Migration 001 : Schéma PostgreSQL / Supabase complet
-- ============================================================================
-- Exécuter ce script dans l'éditeur SQL de votre projet Supabase, puis
-- exécuter /database/policies/rls_policies.sql pour activer la sécurité RLS.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- Fonction générique pour mettre à jour updated_at automatiquement
CREATE OR REPLACE FUNCTION public.set_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

-- 1. profiles : profil utilisateur lié à auth.users
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  full_name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_profiles_updated_at
  BEFORE UPDATE ON public.profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 2. browser_profiles : UN SEUL profil Chromium par utilisateur (UNIQUE user_id)
CREATE TABLE IF NOT EXISTS public.browser_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  profile_dir_name TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'stopped' CHECK (status IN ('running', 'stopped', 'error')),
  storage_used_bytes BIGINT NOT NULL DEFAULT 0,
  last_accessed_at TIMESTAMPTZ,
  last_backup_at TIMESTAMPTZ,
  integrity_status TEXT NOT NULL DEFAULT 'verified' CHECK (integrity_status IN ('verified', 'needs_check', 'restored')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_browser_profiles_user_id ON public.browser_profiles(user_id);

CREATE TRIGGER trg_browser_profiles_updated_at
  BEFORE UPDATE ON public.browser_profiles
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 3. devices : appareils autorisés pour un compte
CREATE TABLE IF NOT EXISTS public.devices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  device_fingerprint TEXT NOT NULL,
  device_name TEXT NOT NULL,
  device_type TEXT NOT NULL DEFAULT 'desktop' CHECK (device_type IN ('desktop', 'mobile', 'tablet')),
  user_agent TEXT,
  is_revoked BOOLEAN NOT NULL DEFAULT FALSE,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE(user_id, device_fingerprint)
);

CREATE INDEX IF NOT EXISTS idx_devices_user_id ON public.devices(user_id);

CREATE TRIGGER trg_devices_updated_at
  BEFORE UPDATE ON public.devices
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 4. browser_sessions : session active unique & verrou de contrôle multi-appareils
CREATE TABLE IF NOT EXISTS public.browser_sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  browser_profile_id UUID NOT NULL UNIQUE REFERENCES public.browser_profiles(id) ON DELETE CASCADE,
  controller_device_id UUID REFERENCES public.devices(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'stopped' CHECK (status IN ('active', 'idle', 'stopped')),
  started_at TIMESTAMPTZ,
  last_activity_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_browser_sessions_user_id ON public.browser_sessions(user_id);

CREATE TRIGGER trg_browser_sessions_updated_at
  BEFORE UPDATE ON public.browser_sessions
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 5. browser_tabs : onglets persistés
CREATE TABLE IF NOT EXISTS public.browser_tabs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  browser_profile_id UUID NOT NULL REFERENCES public.browser_profiles(id) ON DELETE CASCADE,
  url TEXT NOT NULL DEFAULT 'https://www.google.com',
  title TEXT NOT NULL DEFAULT 'Nouvel onglet',
  favicon_url TEXT,
  is_active BOOLEAN NOT NULL DEFAULT FALSE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_browser_tabs_user_profile ON public.browser_tabs(user_id, browser_profile_id, position);

CREATE TRIGGER trg_browser_tabs_updated_at
  BEFORE UPDATE ON public.browser_tabs
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 6. browsing_history : historique de navigation (sans mots de passe ni champs de formulaires)
CREATE TABLE IF NOT EXISTS public.browsing_history (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  browser_profile_id UUID NOT NULL REFERENCES public.browser_profiles(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  favicon_url TEXT,
  visited_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_browsing_history_user_visited ON public.browsing_history(user_id, visited_at DESC);

-- 7. bookmark_folders : dossiers de favoris
CREATE TABLE IF NOT EXISTS public.bookmark_folders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  parent_id UUID REFERENCES public.bookmark_folders(id) ON DELETE CASCADE,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bookmark_folders_user_id ON public.bookmark_folders(user_id);

CREATE TRIGGER trg_bookmark_folders_updated_at
  BEFORE UPDATE ON public.bookmark_folders
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 8. bookmarks : favoris synchronisés
CREATE TABLE IF NOT EXISTS public.bookmarks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  folder_id UUID REFERENCES public.bookmark_folders(id) ON DELETE SET NULL,
  title TEXT NOT NULL,
  url TEXT NOT NULL,
  favicon_url TEXT,
  position INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_bookmarks_user_id ON public.bookmarks(user_id);

CREATE TRIGGER trg_bookmarks_updated_at
  BEFORE UPDATE ON public.bookmarks
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 9. downloads : téléchargements enregistrés dans l'espace personnel
CREATE TABLE IF NOT EXISTS public.downloads (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  browser_profile_id UUID NOT NULL REFERENCES public.browser_profiles(id) ON DELETE CASCADE,
  file_name TEXT NOT NULL,
  relative_path TEXT NOT NULL,
  source_url TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT 'application/octet-stream',
  size_bytes BIGINT NOT NULL DEFAULT 0,
  received_bytes BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'in_progress' CHECK (status IN ('in_progress', 'completed', 'failed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_downloads_user_id ON public.downloads(user_id, created_at DESC);

CREATE TRIGGER trg_downloads_updated_at
  BEFORE UPDATE ON public.downloads
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 10. browser_settings : préférences personnelles de navigation
CREATE TABLE IF NOT EXISTS public.browser_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL UNIQUE REFERENCES auth.users(id) ON DELETE CASCADE,
  homepage_url TEXT NOT NULL DEFAULT 'https://www.google.com',
  search_engine TEXT NOT NULL DEFAULT 'google' CHECK (search_engine IN ('google', 'duckduckgo', 'qwant', 'bing')),
  record_history BOOLEAN NOT NULL DEFAULT TRUE,
  cookie_policy TEXT NOT NULL DEFAULT 'standard' CHECK (cookie_policy IN ('standard', 'block_third_party')),
  max_download_size_mb INTEGER NOT NULL DEFAULT 250,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TRIGGER trg_browser_settings_updated_at
  BEFORE UPDATE ON public.browser_settings
  FOR EACH ROW EXECUTE FUNCTION public.set_updated_at();

-- 11. storage_backups : journal des sauvegardes chiffrées du profil
CREATE TABLE IF NOT EXISTS public.storage_backups (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  browser_profile_id UUID NOT NULL REFERENCES public.browser_profiles(id) ON DELETE CASCADE,
  backup_file_name TEXT NOT NULL,
  checksum_sha256 TEXT NOT NULL,
  size_bytes BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'completed' CHECK (status IN ('completed', 'restoring', 'failed')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_storage_backups_user_id ON public.storage_backups(user_id, created_at DESC);
