import React from 'react';
import {
  ArrowRight,
  Bookmark,
  Download,
  Globe,
  History,
  Laptop,
  Play,
  RotateCcw,
  Settings,
  Square,
} from 'lucide-react';
import type { AppView, DashboardMetrics, DeviceItem, UserProfile } from '../../types/cloudBrowser';
import { formatBytes, formatDateTimeFr } from '../../lib/utils';
import { Button } from '../../components/ui/button';

interface DashboardPageProps {
  profile: UserProfile | null;
  metrics: DashboardMetrics | null;
  currentDevice: DeviceItem | null;
  loading: boolean;
  onNavigateView: (view: AppView) => void;
  onStartOrResumeBrowser: () => void;
  onStopBrowser: () => void;
}

export function DashboardPage({
  profile,
  metrics,
  currentDevice,
  loading,
  onNavigateView,
  onStartOrResumeBrowser,
  onStopBrowser,
}: DashboardPageProps) {
  const firstName =
    profile?.full_name?.trim().split(/\s+/)[0] ||
    profile?.email?.split('@')[0] ||
    'Utilisateur';

  const isRunning = metrics?.status === 'running';
  const storagePct =
    metrics && metrics.storageQuotaBytes > 0
      ? Math.min(100, Math.round((metrics.storageUsedBytes / metrics.storageQuotaBytes) * 100))
      : 0;

  return (
    <div className="mx-auto max-w-6xl space-y-8 p-6 lg:p-8">
      {/* En-tête de bienvenue et action principale */}
      <section className="flex flex-col gap-5 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 pb-6">
        <div className="space-y-1.5">
          <p className="text-xs font-medium text-slate-500">
            Tableau de bord · Profil Chromium unique
          </p>
          <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
            Bonjour, {firstName}
          </h1>
          <p className="text-sm text-slate-600">
            État du navigateur :{' '}
            <span
              className={
                isRunning ? 'font-semibold text-green-700' : 'font-semibold text-slate-700'
              }
            >
              {isRunning ? 'Actif en arrière-plan' : 'Arrêté (profil sauvegardé)'}
            </span>
            <span className="mx-2 text-slate-300" aria-hidden="true">
              ·
            </span>
            Dernier accès :{' '}
            <span className="font-mono text-xs text-slate-700 tabular-nums">
              {formatDateTimeFr(metrics?.lastAccessedAt)}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3 shrink-0">
          {isRunning ? (
            <>
              <Button onClick={onStartOrResumeBrowser}>
                <RotateCcw className="h-4 w-4" />
                Reprendre ma navigation
              </Button>
              <Button variant="outline" onClick={onStopBrowser}>
                <Square className="h-4 w-4" />
                Arrêter
              </Button>
            </>
          ) : (
            <Button onClick={onStartOrResumeBrowser}>
              <Play className="h-4 w-4" />
              Ouvrir mon navigateur
            </Button>
          )}
        </div>
      </section>

      {/* Grille de métriques à niveau unique avec chiffres tabulaires */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 border border-slate-200 rounded-xl bg-white divide-y sm:divide-y-0 sm:divide-x divide-slate-200">
        <div className="p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">Onglets ouverts</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading ? '—' : metrics?.openTabsCount ?? 0}
          </p>
          <p className="text-xs text-slate-500">Restaurés à chaque connexion</p>
        </div>

        <div className="p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">Favoris synchronisés</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading ? '—' : metrics?.bookmarksCount ?? 0}
          </p>
          <p className="text-xs text-slate-500">Disponibles sur tous vos appareils</p>
        </div>

        <div className="p-5 space-y-1">
          <p className="text-xs font-medium text-slate-500">Visites enregistrées</p>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading ? '—' : metrics?.recentHistoryCount ?? 0}
          </p>
          <p className="text-xs text-slate-500">Historique personnel chiffré</p>
        </div>

        <div className="p-5 space-y-2">
          <div className="flex items-center justify-between">
            <p className="text-xs font-medium text-slate-500">Stockage utilisé</p>
            <span className="text-xs font-mono text-slate-500 tabular-nums">{storagePct}%</span>
          </div>
          <p className="text-2xl font-semibold text-slate-900 font-mono tabular-nums">
            {loading ? '—' : formatBytes(metrics?.storageUsedBytes ?? 0)}
          </p>
          <div className="h-1.5 w-full rounded-full bg-slate-100 overflow-hidden">
            <div
              className="h-full bg-blue-600 transition-all duration-200"
              style={{ width: `${storagePct}%` }}
            />
          </div>
        </div>
      </section>

      {/* Accès rapides aux modules */}
      <section className="space-y-4">
        <h2 className="text-base font-semibold text-slate-900">Accès rapides</h2>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          <button
            type="button"
            onClick={onStartOrResumeBrowser}
            className="group flex items-start justify-between rounded-xl border border-slate-200 bg-white p-5 text-left hover:border-blue-300 transition-colors cursor-pointer"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Globe className="h-4 w-4 text-blue-600" />
                <span>{isRunning ? 'Reprendre ma navigation' : 'Ouvrir mon navigateur'}</span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Accéder à votre instance Chromium distante avec tous vos onglets et cookies actifs.
              </p>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-blue-600 shrink-0 mt-0.5" />
          </button>

          <button
            type="button"
            onClick={() => onNavigateView('history')}
            className="group flex items-start justify-between rounded-xl border border-slate-200 bg-white p-5 text-left hover:border-blue-300 transition-colors cursor-pointer"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <History className="h-4 w-4 text-blue-600" />
                <span>Consulter mon historique</span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Parcourir vos visites par période, rechercher une page ou nettoyer vos traces.
              </p>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-blue-600 shrink-0 mt-0.5" />
          </button>

          <button
            type="button"
            onClick={() => onNavigateView('bookmarks')}
            className="group flex items-start justify-between rounded-xl border border-slate-200 bg-white p-5 text-left hover:border-blue-300 transition-colors cursor-pointer"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Bookmark className="h-4 w-4 text-blue-600" />
                <span>Consulter mes favoris</span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Organiser vos sites enregistrés en dossiers synchronisés sur vos appareils.
              </p>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-blue-600 shrink-0 mt-0.5" />
          </button>

          <button
            type="button"
            onClick={() => onNavigateView('downloads')}
            className="group flex items-start justify-between rounded-xl border border-slate-200 bg-white p-5 text-left hover:border-blue-300 transition-colors cursor-pointer"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Download className="h-4 w-4 text-blue-600" />
                <span>Voir mes téléchargements</span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Récupérer sur votre appareil les fichiers téléchargés dans Chromium.
              </p>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-blue-600 shrink-0 mt-0.5" />
          </button>

          <button
            type="button"
            onClick={() => onNavigateView('settings')}
            className="group flex items-start justify-between rounded-xl border border-slate-200 bg-white p-5 text-left hover:border-blue-300 transition-colors cursor-pointer"
          >
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Settings className="h-4 w-4 text-blue-600" />
                <span>Paramètres & confidentialité</span>
              </div>
              <p className="text-xs text-slate-500 leading-relaxed">
                Gérer vos appareils, moteur de recherche, sauvegardes chiffrées et compte.
              </p>
            </div>
            <ArrowRight className="h-4 w-4 text-slate-400 group-hover:text-blue-600 shrink-0 mt-0.5" />
          </button>

          <div className="flex items-start justify-between rounded-xl border border-slate-200 bg-slate-50 p-5">
            <div className="space-y-1.5">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                <Laptop className="h-4 w-4 text-slate-600" />
                <span>Appareil actuel</span>
              </div>
              <p className="text-xs text-slate-600">
                {currentDevice?.device_name || 'Navigateur Web'} ·{' '}
                <span className="font-mono tabular-nums">
                  {metrics?.registeredDevicesCount ?? 1} appareil(s) enregistré(s)
                </span>
              </p>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
}
