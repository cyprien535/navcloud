-- ============================================================================
-- Cloud Browser — Politiques Row Level Security (RLS)
-- ============================================================================
-- Principe absolu : seul le propriétaire authentifié (auth.uid()) peut lire,
-- créer, modifier ou supprimer ses propres données. Aucun accès croisé ni
-- tableau de bord administrateur espion n'est autorisé.
-- ============================================================================

ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browser_profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browser_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browser_tabs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browsing_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookmark_folders ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.bookmarks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.downloads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.browser_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.storage_backups ENABLE ROW LEVEL SECURITY;

-- 1. profiles
CREATE POLICY "profiles_select_own" ON public.profiles
  FOR SELECT USING (auth.uid() = id);
CREATE POLICY "profiles_insert_own" ON public.profiles
  FOR INSERT WITH CHECK (auth.uid() = id);
CREATE POLICY "profiles_update_own" ON public.profiles
  FOR UPDATE USING (auth.uid() = id) WITH CHECK (auth.uid() = id);
CREATE POLICY "profiles_delete_own" ON public.profiles
  FOR DELETE USING (auth.uid() = id);

-- 2. browser_profiles
CREATE POLICY "browser_profiles_select_own" ON public.browser_profiles
  FOR SELECT USING (auth.uid() = user_id);
CREATE POLICY "browser_profiles_insert_own" ON public.browser_profiles
  FOR INSERT WITH CHECK (auth.uid() = user_id);
CREATE POLICY "browser_profiles_update_own" ON public.browser_profiles
  FOR UPDATE USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
CREATE POLICY "browser_profiles_delete_own" ON public.browser_profiles
  FOR DELETE USING (auth.uid() = user_id);

-- 3. devices
CREATE POLICY "devices_all_own" ON public.devices
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 4. browser_sessions
CREATE POLICY "browser_sessions_all_own" ON public.browser_sessions
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 5. browser_tabs
CREATE POLICY "browser_tabs_all_own" ON public.browser_tabs
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 6. browsing_history
CREATE POLICY "browsing_history_all_own" ON public.browsing_history
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 7. bookmark_folders
CREATE POLICY "bookmark_folders_all_own" ON public.bookmark_folders
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 8. bookmarks
CREATE POLICY "bookmarks_all_own" ON public.bookmarks
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 9. downloads
CREATE POLICY "downloads_all_own" ON public.downloads
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 10. browser_settings
CREATE POLICY "browser_settings_all_own" ON public.browser_settings
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);

-- 11. storage_backups
CREATE POLICY "storage_backups_all_own" ON public.storage_backups
  FOR ALL USING (auth.uid() = user_id) WITH CHECK (auth.uid() = user_id);
