import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { ExternalLink, Globe, Search, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../../lib/apiClient';
import { formatDateTimeFr } from '../../lib/utils';
import type { BrowserSettings, HistoryItem } from '../../types/cloudBrowser';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Switch } from '../../components/ui/switch';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

interface HistoryPageProps {
  settings: BrowserSettings | null;
  onSettingsChanged: () => void;
  onOpenInBrowser: (url: string) => void;
}

type HistoryCategory = 'Aujourd’hui' | 'Hier' | 'Cette semaine' | 'Plus ancien';

function categorizeDate(iso: string): HistoryCategory {
  const date = new Date(iso);
  const now = new Date();
  const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const startYesterday = startToday - 24 * 60 * 60 * 1000;
  const startWeek = startToday - 7 * 24 * 60 * 60 * 1000;
  const ts = date.getTime();

  if (ts >= startToday) return 'Aujourd’hui';
  if (ts >= startYesterday) return 'Hier';
  if (ts >= startWeek) return 'Cette semaine';
  return 'Plus ancien';
}

export function HistoryPage({ settings, onSettingsChanged, onOpenInBrowser }: HistoryPageProps) {
  const [items, setItems] = useState<HistoryItem[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);

  const loadHistory = useCallback(async (query = '') => {
    setLoading(true);
    try {
      const qs = query ? `?q=${encodeURIComponent(query)}` : '';
      const data = await apiRequest<{ items: HistoryItem[] }>(`/api/history${qs}`);
      setItems(data.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur chargement historique.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const timer = setTimeout(() => {
      void loadHistory(search);
    }, 200);
    return () => clearTimeout(timer);
  }, [search, loadHistory]);

  const grouped = useMemo(() => {
    const map: Record<HistoryCategory, HistoryItem[]> = {
      'Aujourd’hui': [],
      Hier: [],
      'Cette semaine': [],
      'Plus ancien': [],
    };
    for (const item of items) {
      map[categorizeDate(item.visited_at)].push(item);
    }
    return map;
  }, [items]);

  const handleToggleRecording = async (checked: boolean) => {
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ recordHistory: checked }),
      });
      onSettingsChanged();
      toast.success(
        checked
          ? 'Enregistrement de l’historique activé.'
          : 'Enregistrement de l’historique désactivé.'
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur mise à jour.');
    }
  };

  const handleDeleteEntry = async (id: string) => {
    try {
      await apiRequest(`/api/history/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((i) => i.id !== id));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Suppression impossible.');
    }
  };

  const handleDeletePeriod = async (period: 'today' | 'week' | 'all') => {
    try {
      await apiRequest(`/api/history?period=${period}`, { method: 'DELETE' });
      setConfirmClearOpen(false);
      await loadHistory(search);
      toast.success('Historique supprimé.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur suppression.');
    }
  };

  const categories: HistoryCategory[] = ['Aujourd’hui', 'Hier', 'Cette semaine', 'Plus ancien'];

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6 lg:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Historique de navigation
          </h1>
          <p className="text-sm text-slate-500">
            Seules les adresses et titres visités sont enregistrés. Aucun mot de passe ni champ de
            formulaire n’est conservé.
          </p>
        </div>

        <div className="flex items-center gap-3 rounded-lg border border-slate-200 bg-white px-3.5 py-2 shrink-0">
          <span className="text-xs font-medium text-slate-700">Enregistrer l’historique</span>
          <Switch
            checked={settings?.record_history ?? true}
            onCheckedChange={(checked) => void handleToggleRecording(checked)}
          />
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="relative flex-1 max-w-md">
          <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
          <Input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Rechercher par titre ou URL..."
            className="pl-9"
          />
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleDeletePeriod('today')}
            disabled={items.length === 0}
          >
            Effacer aujourd’hui
          </Button>
          <Button
            size="sm"
            variant="outline"
            onClick={() => void handleDeletePeriod('week')}
            disabled={items.length === 0}
          >
            Effacer cette semaine
          </Button>
          <Button
            size="sm"
            variant="destructive"
            onClick={() => setConfirmClearOpen(true)}
            disabled={items.length === 0}
          >
            Tout effacer
          </Button>
        </div>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">Aucune visite enregistrée</p>
          <p className="text-xs text-slate-500">
            Les pages consultées dans Cloud Browser apparaîtront ici par ordre chronologique.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {categories.map((cat) => {
            const list = grouped[cat];
            if (list.length === 0) return null;
            return (
              <section key={cat} className="space-y-2">
                <h2 className="text-sm font-semibold text-slate-900">
                  {cat} <span className="font-mono text-xs text-slate-400">· {list.length}</span>
                </h2>
                <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
                  {list.map((entry) => (
                    <div
                      key={entry.id}
                      className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-slate-50 transition-colors"
                    >
                      <button
                        type="button"
                        onClick={() => onOpenInBrowser(entry.url)}
                        className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
                      >
                        {entry.favicon_url ? (
                          <img
                            src={entry.favicon_url}
                            alt=""
                            referrerPolicy="no-referrer"
                            className="h-4 w-4 rounded-xs shrink-0"
                            onError={(e) => {
                              (e.currentTarget as HTMLImageElement).style.display = 'none';
                            }}
                          />
                        ) : (
                          <Globe className="h-4 w-4 text-slate-400 shrink-0" />
                        )}
                        <div className="min-w-0 flex-1">
                          <p className="truncate text-sm font-medium text-slate-900">
                            {entry.title || entry.url}
                          </p>
                          <p className="truncate font-mono text-xs text-slate-500">{entry.url}</p>
                        </div>
                      </button>

                      <div className="flex items-center gap-3 shrink-0">
                        <span className="hidden md:inline font-mono text-xs text-slate-400 tabular-nums">
                          {formatDateTimeFr(entry.visited_at)}
                        </span>
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Ouvrir dans le navigateur"
                          aria-label="Ouvrir dans le navigateur"
                          onClick={() => onOpenInBrowser(entry.url)}
                        >
                          <ExternalLink className="h-4 w-4 text-slate-500" />
                        </Button>
                        <Button
                          size="icon"
                          variant="ghost"
                          title="Supprimer cette entrée"
                          aria-label="Supprimer cette entrée"
                          onClick={() => void handleDeleteEntry(entry.id)}
                        >
                          <Trash2 className="h-4 w-4 text-slate-500 hover:text-red-600" />
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              </section>
            );
          })}
        </div>
      )}

      <Dialog open={confirmClearOpen} onOpenChange={setConfirmClearOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Effacer tout l’historique ?</DialogTitle>
            <DialogDescription>
              Toutes les entrées de navigation enregistrées seront définitivement supprimées de votre
              compte.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setConfirmClearOpen(false)}>
              Annuler
            </Button>
            <Button variant="destructive" onClick={() => void handleDeletePeriod('all')}>
              Confirmer la suppression
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
