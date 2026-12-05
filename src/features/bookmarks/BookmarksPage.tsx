import React, { useMemo, useState } from 'react';
import {
  ExternalLink,
  Folder,
  FolderPlus,
  Globe,
  Pencil,
  Plus,
  Search,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../../lib/apiClient';
import type { BookmarkFolder, BookmarkItem } from '../../types/cloudBrowser';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

interface BookmarksPageProps {
  folders: BookmarkFolder[];
  bookmarks: BookmarkItem[];
  onRefresh: () => void;
  onOpenInBrowser: (url: string) => void;
}

export function BookmarksPage({
  folders,
  bookmarks,
  onRefresh,
  onOpenInBrowser,
}: BookmarksPageProps) {
  const [selectedFolderId, setSelectedFolderId] = useState<string | 'all' | 'unfiled'>('all');
  const [search, setSearch] = useState('');
  const [folderNameInput, setFolderNameInput] = useState('');
  const [folderDialogOpen, setFolderDialogOpen] = useState(false);

  const [bookmarkDialogOpen, setBookmarkDialogOpen] = useState(false);
  const [editingBookmark, setEditingBookmark] = useState<BookmarkItem | null>(null);
  const [bmTitle, setBmTitle] = useState('');
  const [bmUrl, setBmUrl] = useState('');
  const [bmFolderId, setBmFolderId] = useState<string>('');

  const filteredBookmarks = useMemo(() => {
    const q = search.trim().toLowerCase();
    return bookmarks.filter((b) => {
      if (selectedFolderId === 'unfiled' && b.folder_id !== null) return false;
      if (selectedFolderId !== 'all' && selectedFolderId !== 'unfiled' && b.folder_id !== selectedFolderId) {
        return false;
      }
      if (q) {
        return b.title.toLowerCase().includes(q) || b.url.toLowerCase().includes(q);
      }
      return true;
    });
  }, [bookmarks, selectedFolderId, search]);

  const openCreateBookmark = () => {
    setEditingBookmark(null);
    setBmTitle('');
    setBmUrl('https://');
    setBmFolderId(
      selectedFolderId !== 'all' && selectedFolderId !== 'unfiled' ? selectedFolderId : ''
    );
    setBookmarkDialogOpen(true);
  };

  const openEditBookmark = (bm: BookmarkItem) => {
    setEditingBookmark(bm);
    setBmTitle(bm.title);
    setBmUrl(bm.url);
    setBmFolderId(bm.folder_id || '');
    setBookmarkDialogOpen(true);
  };

  const handleSaveBookmark = async (e: React.FormEvent) => {
    e.preventDefault();
    try {
      if (editingBookmark) {
        await apiRequest(`/api/bookmarks/${encodeURIComponent(editingBookmark.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            title: bmTitle,
            url: bmUrl,
            folderId: bmFolderId || null,
          }),
        });
        toast.success('Favori modifié.');
      } else {
        await apiRequest('/api/bookmarks', {
          method: 'POST',
          body: JSON.stringify({
            title: bmTitle,
            url: bmUrl,
            folderId: bmFolderId || null,
          }),
        });
        toast.success('Favori ajouté.');
      }
      setBookmarkDialogOpen(false);
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur enregistrement.');
    }
  };

  const handleDeleteBookmark = async (id: string) => {
    try {
      await apiRequest(`/api/bookmarks/${encodeURIComponent(id)}`, { method: 'DELETE' });
      onRefresh();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Suppression impossible.');
    }
  };

  const handleCreateFolder = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!folderNameInput.trim()) return;
    try {
      await apiRequest('/api/bookmark-folders', {
        method: 'POST',
        body: JSON.stringify({ name: folderNameInput.trim() }),
      });
      setFolderNameInput('');
      setFolderDialogOpen(false);
      onRefresh();
      toast.success('Dossier créé.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur création dossier.');
    }
  };

  const handleDeleteFolder = async (folderId: string) => {
    try {
      await apiRequest(`/api/bookmark-folders/${encodeURIComponent(folderId)}`, {
        method: 'DELETE',
      });
      if (selectedFolderId === folderId) setSelectedFolderId('all');
      onRefresh();
      toast.success('Dossier supprimé.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur suppression dossier.');
    }
  };

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6 lg:p-8">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between border-b border-slate-200 pb-5">
        <div className="space-y-1">
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">Favoris</h1>
          <p className="text-sm text-slate-500">
            Organisez vos sites enregistrés. Synchronisés automatiquement sur tous vos appareils.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Button variant="outline" onClick={() => setFolderDialogOpen(true)}>
            <FolderPlus className="h-4 w-4" />
            Nouveau dossier
          </Button>
          <Button onClick={openCreateBookmark}>
            <Plus className="h-4 w-4" />
            Ajouter un favori
          </Button>
        </div>
      </div>

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
        {/* Colonne dossiers */}
        <aside className="lg:col-span-3 space-y-1">
          <button
            type="button"
            onClick={() => setSelectedFolderId('all')}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium cursor-pointer ${
              selectedFolderId === 'all'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <span>Tous les favoris</span>
            <span className="font-mono text-xs tabular-nums">{bookmarks.length}</span>
          </button>

          <button
            type="button"
            onClick={() => setSelectedFolderId('unfiled')}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-sm font-medium cursor-pointer ${
              selectedFolderId === 'unfiled'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <span>Sans dossier</span>
            <span className="font-mono text-xs tabular-nums">
              {bookmarks.filter((b) => b.folder_id === null).length}
            </span>
          </button>

          <div className="pt-3 border-t border-slate-200 space-y-1">
            {folders.map((folder) => (
              <div
                key={folder.id}
                className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm ${
                  selectedFolderId === folder.id
                    ? 'bg-blue-50 text-blue-700 font-medium'
                    : 'text-slate-700 hover:bg-slate-100'
                }`}
              >
                <button
                  type="button"
                  onClick={() => setSelectedFolderId(folder.id)}
                  className="flex flex-1 items-center gap-2 truncate text-left cursor-pointer"
                >
                  <Folder className="h-4 w-4 shrink-0" />
                  <span className="truncate">{folder.name}</span>
                </button>
                <button
                  type="button"
                  aria-label="Supprimer le dossier"
                  onClick={() => void handleDeleteFolder(folder.id)}
                  className="p-1 text-slate-400 hover:text-red-600 cursor-pointer"
                >
                  <Trash2 className="h-3.5 w-3.5" />
                </button>
              </div>
            ))}
          </div>
        </aside>

        {/* Liste des favoris */}
        <div className="lg:col-span-9 space-y-4">
          <div className="relative max-w-md">
            <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Rechercher un favori..."
              className="pl-9"
            />
          </div>

          {filteredBookmarks.length === 0 ? (
            <div className="rounded-xl border border-slate-200 bg-white p-10 text-center space-y-3">
              <p className="text-sm font-semibold text-slate-900">Aucun favori dans cette vue</p>
              <p className="text-xs text-slate-500">
                Ajoutez des sites depuis le navigateur ou avec le bouton ci-dessus.
              </p>
              <Button size="sm" onClick={openCreateBookmark}>
                Ajouter un favori
              </Button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">
              {filteredBookmarks.map((bm) => (
                <div
                  key={bm.id}
                  className="flex items-center justify-between gap-4 px-4 py-3 hover:bg-slate-50 transition-colors"
                >
                  <button
                    type="button"
                    onClick={() => onOpenInBrowser(bm.url)}
                    className="flex min-w-0 flex-1 items-center gap-3 text-left cursor-pointer"
                  >
                    {bm.favicon_url ? (
                      <img
                        src={bm.favicon_url}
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
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{bm.title}</p>
                      <p className="truncate font-mono text-xs text-slate-500">{bm.url}</p>
                    </div>
                  </button>

                  <div className="flex items-center gap-1 shrink-0">
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Ouvrir dans le navigateur"
                      aria-label="Ouvrir"
                      onClick={() => onOpenInBrowser(bm.url)}
                    >
                      <ExternalLink className="h-4 w-4 text-slate-500" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Modifier"
                      aria-label="Modifier"
                      onClick={() => openEditBookmark(bm)}
                    >
                      <Pencil className="h-4 w-4 text-slate-500" />
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Supprimer"
                      aria-label="Supprimer"
                      onClick={() => void handleDeleteBookmark(bm.id)}
                    >
                      <Trash2 className="h-4 w-4 text-slate-500 hover:text-red-600" />
                    </Button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Modale Dossier */}
      <Dialog open={folderDialogOpen} onOpenChange={setFolderDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Nouveau dossier de favoris</DialogTitle>
            <DialogDescription>
              Classez vos favoris par thématique ou projet.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleCreateFolder} className="space-y-4">
            <Input
              required
              placeholder="Ex. Travail, Banque, Documentation"
              value={folderNameInput}
              onChange={(e) => setFolderNameInput(e.target.value)}
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setFolderDialogOpen(false)}>
                Annuler
              </Button>
              <Button type="submit">Créer le dossier</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modale Favori */}
      <Dialog open={bookmarkDialogOpen} onOpenChange={setBookmarkDialogOpen}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>
              {editingBookmark ? 'Modifier le favori' : 'Ajouter un favori'}
            </DialogTitle>
            <DialogDescription>
              Renseignez le nom et l’adresse complète du site.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveBookmark} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Nom</span>
              <Input
                required
                placeholder="Ex. Documentation officielle"
                value={bmTitle}
                onChange={(e) => setBmTitle(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Adresse URL</span>
              <Input
                required
                type="url"
                placeholder="https://exemple.fr"
                value={bmUrl}
                onChange={(e) => setBmUrl(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Dossier</span>
              <select
                value={bmFolderId}
                onChange={(e) => setBmFolderId(e.target.value)}
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="">Sans dossier</option>
                {folders.map((f) => (
                  <option key={f.id} value={f.id}>
                    {f.name}
                  </option>
                ))}
              </select>
            </label>
            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => setBookmarkDialogOpen(false)}
              >
                Annuler
              </Button>
              <Button type="submit">Enregistrer</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
