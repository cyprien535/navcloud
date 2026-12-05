import React, { useCallback, useEffect, useState } from 'react';
import { Download, FileText, RefreshCw, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest, downloadProtectedFile } from '../../lib/apiClient';
import { formatBytes, formatDateTimeFr } from '../../lib/utils';
import type { DownloadItem } from '../../types/cloudBrowser';
import { Button } from '../../components/ui/button';

export function DownloadsPage() {
  const [items, setItems] = useState<DownloadItem[]>([]);
  const [loading, setLoading] = useState(true);

  const loadDownloads = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<{ items: DownloadItem[] }>('/api/downloads');
      setItems(data.items);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur chargement téléchargements.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadDownloads();
  }, [loadDownloads]);

  const handleDownloadLocal = async (dl: DownloadItem) => {
    try {
      await downloadProtectedFile(dl.id, dl.file_name);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur téléchargement.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await apiRequest(`/api/downloads/${encodeURIComponent(id)}`, { method: 'DELETE' });
      setItems((prev) => prev.filter((item) => item.id !== id));
      toast.success('Fichier supprimé de votre espace personnel.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur suppression.');
    }
  };

  const statusLabel = (status: DownloadItem['status']) => {
    if (status === 'completed') return 'Terminé';
    if (status === 'in_progress') return 'En cours';
    if (status === 'failed') return 'Échoué';
    return 'Annulé';
  };

  return (
    <div className="mx-auto max-w-5xl space-y-6 p-6 lg:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Téléchargements</h1>
          <p className="text-sm text-slate-500">
            Fichiers récupérés depuis Chromium et stockés dans votre répertoire privé isolé.
          </p>
        </div>

        <Button variant="outline" onClick={() => void loadDownloads()}>
          <RefreshCw className="h-4 w-4" />
          Actualiser
        </Button>
      </div>

      {loading ? (
        <div className="space-y-3">
          {[1, 2, 3].map((n) => (
            <div key={n} className="h-12 rounded-lg bg-slate-100 animate-pulse" />
          ))}
        </div>
      ) : items.length === 0 ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-2">
          <p className="text-sm font-semibold text-slate-900">Aucun fichier téléchargé</p>
          <p className="text-xs text-slate-500">
            Tout fichier téléchargé dans votre navigateur Chromium distant sera enregistré ici pour
            être récupéré depuis n’importe quel appareil.
          </p>
        </div>
      ) : (
        <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white">
          <table className="w-full text-left text-sm">
            <thead className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
              <tr>
                <th className="px-4 py-3">Fichier</th>
                <th className="px-4 py-3">État</th>
                <th className="px-4 py-3 text-right">Taille</th>
                <th className="px-4 py-3">Date</th>
                <th className="px-4 py-3 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-200">
              {items.map((dl) => (
                <tr key={dl.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <FileText className="h-4 w-4 text-slate-400 shrink-0" />
                      <div className="min-w-0">
                        <p className="truncate font-medium text-slate-900 max-w-[260px]">
                          {dl.file_name}
                        </p>
                        {dl.source_url && (
                          <p className="truncate font-mono text-[11px] text-slate-400 max-w-[260px]">
                            {dl.source_url}
                          </p>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="px-4 py-3 text-xs font-medium">
                    <span
                      className={
                        dl.status === 'completed'
                          ? 'text-green-700'
                          : dl.status === 'failed'
                            ? 'text-red-700'
                            : 'text-amber-700'
                      }
                    >
                      {statusLabel(dl.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right font-mono text-xs text-slate-700 tabular-nums">
                    {formatBytes(dl.size_bytes)}
                  </td>
                  <td className="px-4 py-3 font-mono text-xs text-slate-500 tabular-nums">
                    {formatDateTimeFr(dl.created_at)}
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="inline-flex items-center gap-1">
                      {dl.status === 'completed' && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => void handleDownloadLocal(dl)}
                        >
                          <Download className="h-3.5 w-3.5" />
                          Récupérer
                        </Button>
                      )}
                      <Button
                        size="icon"
                        variant="ghost"
                        aria-label="Supprimer le fichier"
                        onClick={() => void handleDelete(dl.id)}
                      >
                        <Trash2 className="h-4 w-4 text-slate-500 hover:text-red-600" />
                      </Button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
