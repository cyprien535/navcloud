import React, { useCallback, useEffect, useState } from 'react';
import {
  Bookmark,
  Download,
  Globe,
  History,
  LayoutDashboard,
  LogOut,
  Menu,
  Settings,
  Users,
  X,
} from 'lucide-react';
import { Toaster, toast } from 'sonner';
import { APP_CONFIG } from './config/appConfig';
import { apiRequest } from './lib/apiClient';
import {
  getOrCreateDeviceIdentity,
  getSupabaseClient,
  initRuntimeConfig,
  isSupabaseClientConfigured,
} from './lib/supabaseClient';
import type {
  AppView,
  BookmarkFolder,
  BookmarkItem,
  BrowserProfile,
  BrowserSettings,
  DashboardMetrics,
  DeviceItem,
  UserProfile,
} from './types/cloudBrowser';
import { AuthPortal } from './features/auth/AuthPortal';
import { DashboardPage } from './features/dashboard/DashboardPage';
import { BrowserWorkspace } from './features/browser/BrowserWorkspace';
import { HistoryPage } from './features/history/HistoryPage';
import { BookmarksPage } from './features/bookmarks/BookmarksPage';
import { DownloadsPage } from './features/downloads/DownloadsPage';
import { SettingsPage } from './features/settings/SettingsPage';
import { ProfilesPage } from './features/profiles/ProfilesPage';
import { Button } from './components/ui/button';

export default function App() {
  const [authChecked, setAuthChecked] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [resetMode, setResetMode] = useState(false);

  const [view, setView] = useState<AppView>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [_browserProfile, setBrowserProfile] = useState<BrowserProfile | null>(null);
  const [settings, setSettings] = useState<BrowserSettings | null>(null);
  const [currentDevice, setCurrentDevice] = useState<DeviceItem | null>(null);
  const [metrics, setMetrics] = useState<DashboardMetrics | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(false);

  const [bookmarkFolders, setBookmarkFolders] = useState<BookmarkFolder[]>([]);
  const [bookmarks, setBookmarks] = useState<BookmarkItem[]>([]);
  const [pendingOpenUrl, setPendingOpenUrl] = useState<string | null>(null);

  const loadWorkspaceData = useCallback(async () => {
    setMetricsLoading(true);
    try {
      const dev = getOrCreateDeviceIdentity();
      const boot = await apiRequest<{
        profile: UserProfile;
        browserProfile: BrowserProfile;
        settings: BrowserSettings;
        device: DeviceItem;
      }>('/api/bootstrap', {
        method: 'POST',
        body: JSON.stringify(dev),
      });

      setProfile(boot.profile);
      setBrowserProfile(boot.browserProfile);
      setSettings(boot.settings);
      setCurrentDevice(boot.device);

      const [dash, bm] = await Promise.all([
        apiRequest<DashboardMetrics>('/api/dashboard'),
        apiRequest<{ folders: BookmarkFolder[]; bookmarks: BookmarkItem[] }>('/api/bookmarks'),
      ]);

      setMetrics(dash);
      setBookmarkFolders(bm.folders);
      setBookmarks(bm.bookmarks);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur de chargement du profil.');
    } finally {
      setMetricsLoading(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('mode') === 'reset' || window.location.hash.includes('type=recovery')) {
      setResetMode(true);
    }

    let active = true;
    let unsubscribe: (() => void) | null = null;

    void initRuntimeConfig().then(() => {
      if (!active) return;

      if (!isSupabaseClientConfigured()) {
        setAuthChecked(true);
        setAuthenticated(false);
        return;
      }

      const supabase = getSupabaseClient()!;
      supabase.auth.getSession().then(({ data }) => {
        if (!active) return;
        const hasSession = Boolean(data.session);
        setAuthenticated(hasSession);
        setAuthChecked(true);
        if (hasSession) {
          void loadWorkspaceData();
        }
      });

      const { data: sub } = supabase.auth.onAuthStateChange((event, session) => {
        if (event === 'PASSWORD_RECOVERY') {
          setResetMode(true);
        }
        const isSignedIn = Boolean(session);
        setAuthenticated(isSignedIn);
        if (isSignedIn && event === 'SIGNED_IN') {
          void loadWorkspaceData();
        }
      });

      unsubscribe = () => sub.subscription.unsubscribe();
    });

    return () => {
      active = false;
      if (unsubscribe) unsubscribe();
    };
  }, [loadWorkspaceData]);

  const handleLogout = async () => {
    const supabase = getSupabaseClient();
    if (supabase) {
      await supabase.auth.signOut();
    }
    setAuthenticated(false);
    setProfile(null);
    setBrowserProfile(null);
    setMetrics(null);
    setView('dashboard');
  };

  const handleStopBrowser = async () => {
    try {
      await apiRequest('/api/browser/stop', { method: 'POST' });
      toast.info('Navigateur arrêté. Votre profil et vos onglets restent conservés.');
      await loadWorkspaceData();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur lors de l’arrêt.');
    }
  };

  const handleOpenInBrowser = (url: string) => {
    setPendingOpenUrl(url);
    setView('browser');
  };

  if (!authChecked) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-white text-sm text-slate-500">
        Chargement de {APP_CONFIG.appName}...
      </div>
    );
  }

  if (!authenticated || resetMode) {
    return (
      <>
        <Toaster position="top-right" richColors />
        <AuthPortal
          initialMode={resetMode ? 'reset' : 'login'}
          onAuthenticated={() => {
            setResetMode(false);
            setAuthenticated(true);
            void loadWorkspaceData();
          }}
        />
      </>
    );
  }

  const navItems: Array<{ id: AppView; label: string; icon: React.ComponentType<{ className?: string }> }> = [
    { id: 'dashboard', label: 'Tableau de bord', icon: LayoutDashboard },
    { id: 'browser', label: 'Navigateur', icon: Globe },
    { id: 'profiles', label: 'Profils Chrome', icon: Users },
    { id: 'history', label: 'Historique', icon: History },
    { id: 'bookmarks', label: 'Favoris', icon: Bookmark },
    { id: 'downloads', label: 'Téléchargements', icon: Download },
    { id: 'settings', label: 'Paramètres', icon: Settings },
  ];

  const selectView = (next: AppView) => {
    setView(next);
    setMobileMenuOpen(false);
    if (next === 'dashboard') {
      void loadWorkspaceData();
    }
  };

  return (
    <div className="flex h-screen w-screen overflow-hidden bg-slate-50 text-slate-900">
      <Toaster position="top-right" richColors />

      {/* Barre latérale bureau (256px) */}
      <aside className="hidden lg:flex w-64 shrink-0 flex-col border-r border-slate-200 bg-white">
        <div className="flex h-14 items-center gap-2.5 border-b border-slate-200 px-5">
          <Globe className="h-5 w-5 text-blue-600 shrink-0" />
          <span className="text-base font-bold tracking-tight text-slate-900 truncate">
            {APP_CONFIG.appName}
          </span>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = view === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => selectView(item.id)}
                className={`flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-blue-50 text-blue-700'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className={`h-4 w-4 shrink-0 ${active ? 'text-blue-600' : 'text-slate-400'}`} />
                <span className="whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </nav>

        <div className="border-t border-slate-200 p-3 space-y-2">
          <div className="px-2 py-1">
            <p className="truncate text-xs font-semibold text-slate-900">
              {profile?.full_name || 'Mon compte'}
            </p>
            <p className="truncate text-[11px] text-slate-500">{profile?.email}</p>
          </div>
          <Button
            variant="outline"
            size="sm"
            className="w-full justify-start"
            onClick={() => void handleLogout()}
          >
            <LogOut className="h-3.5 w-3.5" />
            Déconnexion
          </Button>
        </div>
      </aside>

      {/* Contenu principal + barre mobile compacte (<15% hauteur) */}
      <div className="flex flex-1 flex-col min-w-0 overflow-hidden">
        <header className="flex lg:hidden h-12 shrink-0 items-center justify-between border-b border-slate-200 bg-white px-4">
          <div className="flex items-center gap-2">
            <Globe className="h-4 w-4 text-blue-600" />
            <span className="text-sm font-bold text-slate-900">{APP_CONFIG.appName}</span>
          </div>
          <div className="flex items-center gap-2">
            {view !== 'browser' && (
              <Button size="sm" onClick={() => selectView('browser')}>
                Navigateur
              </Button>
            )}
            <button
              type="button"
              aria-label="Menu"
              onClick={() => setMobileMenuOpen((v) => !v)}
              className="rounded-lg p-1.5 text-slate-600 hover:bg-slate-100"
            >
              {mobileMenuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
            </button>
          </div>
        </header>

        {mobileMenuOpen && (
          <div className="lg:hidden border-b border-slate-200 bg-white px-3 py-2 space-y-1">
            {navItems.map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => selectView(item.id)}
                  className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium ${
                    view === item.id ? 'bg-blue-50 text-blue-700' : 'text-slate-700'
                  }`}
                >
                  <Icon className="h-4 w-4" />
                  <span>{item.label}</span>
                </button>
              );
            })}
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium text-red-600"
            >
              <LogOut className="h-4 w-4" />
              <span>Déconnexion</span>
            </button>
          </div>
        )}

        <main className="flex-1 overflow-y-auto">
          {view === 'dashboard' && (
            <DashboardPage
              profile={profile}
              metrics={metrics}
              currentDevice={currentDevice}
              loading={metricsLoading}
              onNavigateView={selectView}
              onStartOrResumeBrowser={() => selectView('browser')}
              onStopBrowser={() => void handleStopBrowser()}
            />
          )}

          {view === 'browser' && (
            <BrowserWorkspace
              profile={profile}
              settings={settings}
              currentDevice={currentDevice}
              bookmarks={bookmarks}
              pendingOpenUrl={pendingOpenUrl}
              onClearPendingUrl={() => setPendingOpenUrl(null)}
              onBookmarksChanged={() => void loadWorkspaceData()}
              onOpenDashboard={() => selectView('dashboard')}
              onOpenProfiles={() => selectView('profiles')}
              onOpenSettings={() => selectView('settings')}
              onLogout={() => void handleLogout()}
            />
          )}

          {view === 'profiles' && (
            <ProfilesPage
              onOpenInBrowser={(url) => {
                if (url) {
                  setPendingOpenUrl(url);
                }
                selectView('browser');
              }}
            />
          )}

          {view === 'history' && (
            <HistoryPage
              settings={settings}
              onSettingsChanged={() => void loadWorkspaceData()}
              onOpenInBrowser={handleOpenInBrowser}
            />
          )}

          {view === 'bookmarks' && (
            <BookmarksPage
              folders={bookmarkFolders}
              bookmarks={bookmarks}
              onRefresh={() => void loadWorkspaceData()}
              onOpenInBrowser={handleOpenInBrowser}
            />
          )}

          {view === 'downloads' && <DownloadsPage />}

          {view === 'settings' && (
            <SettingsPage
              profile={profile}
              settings={settings}
              currentDeviceId={currentDevice?.id ?? null}
              onRefreshAll={() => void loadWorkspaceData()}
              onAccountDeleted={() => void handleLogout()}
            />
          )}
        </main>
      </div>
    </div>
  );
}
