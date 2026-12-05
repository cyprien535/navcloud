import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Cookie,
  ExternalLink,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Loader2,
  Pencil,
  Plus,
  Search,
  ShieldCheck,
  Trash2,
  UserCircle2,
} from 'lucide-react';
import { toast } from 'sonner';
import { apiRequest } from '../../lib/apiClient';
import { formatBytes, formatDateTimeFr } from '../../lib/utils';
import type { ChromeSubProfileItem, ConnectedServiceItem } from '../../types/cloudBrowser';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';

interface ProfilesPageProps {
  onOpenInBrowser: (url?: string) => void;
}

interface CookieRecord {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'Strict' | 'Lax' | 'None';
}

const PROFILE_COLORS = [
  { value: '#2563eb', label: 'Bleu' },
  { value: '#16a34a', label: 'Vert' },
  { value: '#9333ea', label: 'Violet' },
  { value: '#d97706', label: 'Ambre' },
  { value: '#dc2626', label: 'Rouge' },
  { value: '#0891b2', label: 'Cyan' },
];

export function ProfilesPage({ onOpenInBrowser }: ProfilesPageProps) {
  const [profiles, setProfiles] = useState<ChromeSubProfileItem[]>([]);
  const [services, setServices] = useState<ConnectedServiceItem[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>('default');
  const [browserStatus, setBrowserStatus] = useState<'running' | 'stopped'>('stopped');
  const [loading, setLoading] = useState(true);

  const [newName, setNewName] = useState('');
  const [newColor, setNewColor] = useState('#2563eb');
  const [creating, setCreating] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);

  const [editingProfile, setEditingProfile] = useState<ChromeSubProfileItem | null>(null);
  const [editName, setEditName] = useState('');
  const [editColor, setEditColor] = useState('#2563eb');
  const [savingEdit, setSavingEdit] = useState(false);

  const [deletingProfile, setDeletingProfile] = useState<ChromeSubProfileItem | null>(null);

  // Gestionnaire avancé des cookies (ajout manuel, import JSON, suppression protégée par mot de passe)
  const [cookieProfile, setCookieProfile] = useState<ChromeSubProfileItem | null>(null);
  const [cookieTab, setCookieTab] = useState<'add' | 'import' | 'list'>('add');
  const [cookiesList, setCookiesList] = useState<CookieRecord[]>([]);
  const [loadingCookies, setLoadingCookies] = useState(false);
  const [cookieSearch, setCookieSearch] = useState('');
  const [revealedCookies, setRevealedCookies] = useState<Record<string, boolean>>({});

  // Formulaire ajout manuel d'un cookie
  const [cName, setCName] = useState('');
  const [cValue, setCValue] = useState('');
  const [cDomain, setCDomain] = useState('');
  const [cPath, setCPath] = useState('/');
  const [cSameSite, setCSameSite] = useState<'Lax' | 'Strict' | 'None'>('Lax');
  const [cSecure, setCSecure] = useState(true);
  const [cHttpOnly, setCHttpOnly] = useState(false);
  const [cDays, setCDays] = useState('30');
  const [addingCookie, setAddingCookie] = useState(false);

  // Import JSON
  const [jsonInput, setJsonInput] = useState('');
  const [importingJson, setImportingJson] = useState(false);

  // Protection par mot de passe pour toute suppression de cookie(s)
  const [passwordPrompt, setPasswordPrompt] = useState<
    | null
    | { mode: 'clear_all' }
    | { mode: 'delete_one'; cookie: CookieRecord }
  >(null);
  const [confirmPassword, setConfirmPassword] = useState('');
  const [verifyingPassword, setVerifyingPassword] = useState(false);

  const loadProfiles = useCallback(async () => {
    try {
      const res = await apiRequest<{
        activeProfileId: string;
        browserStatus: 'running' | 'stopped';
        profiles: ChromeSubProfileItem[];
        services: ConnectedServiceItem[];
      }>('/api/chrome-profiles');
      setProfiles(res.profiles);
      setServices(res.services);
      setActiveProfileId(res.activeProfileId);
      setBrowserStatus(res.browserStatus);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur chargement des profils Chrome.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const loadCookiesForProfile = useCallback(async (profileId: string) => {
    setLoadingCookies(true);
    try {
      const res = await apiRequest<{ cookies: CookieRecord[] }>(
        `/api/chrome-profiles/${encodeURIComponent(profileId)}/cookies`
      );
      setCookiesList(res.cookies);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Impossible de lire les cookies.');
    } finally {
      setLoadingCookies(false);
    }
  }, []);

  const openCookieManager = (prof: ChromeSubProfileItem) => {
    setCookieProfile(prof);
    setCookieTab('add');
    setCookieSearch('');
    setRevealedCookies({});
    setPasswordPrompt(null);
    setConfirmPassword('');
    void loadCookiesForProfile(prof.id);
  };

  const handleCreateProfile = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      toast.error('Veuillez saisir un nom pour le profil.');
      return;
    }
    setCreating(true);
    try {
      await apiRequest('/api/chrome-profiles', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), color: newColor }),
      });
      setNewName('');
      await loadProfiles();
      toast.success('Nouveau profil Chrome isolé créé.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Création impossible.');
    } finally {
      setCreating(false);
    }
  };

  const handleActivateProfile = async (profileId: string, openBrowserAfter = false) => {
    setSwitchingId(profileId);
    try {
      await apiRequest(`/api/chrome-profiles/${encodeURIComponent(profileId)}/activate`, {
        method: 'POST',
      });
      await loadProfiles();
      toast.success('Profil Chrome activé.');
      if (openBrowserAfter) {
        onOpenInBrowser();
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Impossible de changer de profil.');
    } finally {
      setSwitchingId(null);
    }
  };

  const handleAddSingleCookie = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cookieProfile) return;
    if (!cName.trim() || !cDomain.trim()) {
      toast.error('Le nom et le domaine du cookie sont obligatoires.');
      return;
    }
    setAddingCookie(true);
    try {
      const daysNum = Number(cDays);
      const expires =
        Number.isFinite(daysNum) && daysNum > 0
          ? Math.floor(Date.now() / 1000) + Math.round(daysNum * 86400)
          : undefined;
      await apiRequest(
        `/api/chrome-profiles/${encodeURIComponent(cookieProfile.id)}/cookies`,
        {
          method: 'POST',
          body: JSON.stringify({
            cookies: [
              {
                name: cName.trim(),
                value: cValue,
                domain: cDomain.trim(),
                path: cPath.trim() || '/',
                sameSite: cSameSite,
                secure: cSecure || cSameSite === 'None',
                httpOnly: cHttpOnly,
                ...(expires ? { expires } : {}),
              },
            ],
          }),
        }
      );
      setCName('');
      setCValue('');
      toast.success(`Cookie ajouté au profil « ${cookieProfile.name} ».`);
      await Promise.all([loadCookiesForProfile(cookieProfile.id), loadProfiles()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Ajout du cookie impossible.');
    } finally {
      setAddingCookie(false);
    }
  };

  const handleImportJsonCookies = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cookieProfile) return;
    if (!jsonInput.trim()) {
      toast.error('Collez un JSON de cookies valide.');
      return;
    }
    setImportingJson(true);
    try {
      let parsed: unknown;
      try {
        parsed = JSON.parse(jsonInput);
      } catch {
        throw new Error('JSON invalide. Vérifiez le format collé.');
      }
      const res = await apiRequest<{ ok: boolean; addedCount: number }>(
        `/api/chrome-profiles/${encodeURIComponent(cookieProfile.id)}/cookies`,
        {
          method: 'POST',
          body: JSON.stringify({ cookies: parsed }),
        }
      );
      setJsonInput('');
      toast.success(`${res.addedCount} cookie(s) importé(s) dans « ${cookieProfile.name} ».`);
      setCookieTab('list');
      await Promise.all([loadCookiesForProfile(cookieProfile.id), loadProfiles()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Importation impossible.');
    } finally {
      setImportingJson(false);
    }
  };

  const handleConfirmProtectedDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!cookieProfile || !passwordPrompt) return;
    if (!confirmPassword) {
      toast.error('Veuillez saisir votre mot de passe.');
      return;
    }
    setVerifyingPassword(true);
    try {
      if (passwordPrompt.mode === 'clear_all') {
        await apiRequest(
          `/api/chrome-profiles/${encodeURIComponent(cookieProfile.id)}/clear-cookies`,
          {
            method: 'POST',
            body: JSON.stringify({ password: confirmPassword }),
          }
        );
        toast.success(`Tous les cookies de « ${cookieProfile.name} » ont été supprimés.`);
      } else {
        await apiRequest(
          `/api/chrome-profiles/${encodeURIComponent(cookieProfile.id)}/cookies`,
          {
            method: 'DELETE',
            body: JSON.stringify({
              password: confirmPassword,
              name: passwordPrompt.cookie.name,
              domain: passwordPrompt.cookie.domain,
              path: passwordPrompt.cookie.path,
            }),
          }
        );
        toast.success(`Cookie « ${passwordPrompt.cookie.name} » supprimé.`);
      }
      setPasswordPrompt(null);
      setConfirmPassword('');
      await Promise.all([loadCookiesForProfile(cookieProfile.id), loadProfiles()]);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Mot de passe incorrect ou suppression impossible.');
    } finally {
      setVerifyingPassword(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProfile) return;
    setSavingEdit(true);
    try {
      await apiRequest(`/api/chrome-profiles/${encodeURIComponent(editingProfile.id)}`, {
        method: 'PATCH',
        body: JSON.stringify({ name: editName.trim(), color: editColor }),
      });
      setEditingProfile(null);
      await loadProfiles();
      toast.success('Profil mis à jour.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Modification impossible.');
    } finally {
      setSavingEdit(false);
    }
  };

  const handleConfirmDelete = async () => {
    if (!deletingProfile) return;
    try {
      await apiRequest(`/api/chrome-profiles/${encodeURIComponent(deletingProfile.id)}`, {
        method: 'DELETE',
      });
      setDeletingProfile(null);
      await loadProfiles();
      toast.success('Profil Chrome supprimé.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Suppression impossible.');
    }
  };

  const filteredCookies = useMemo(() => {
    const q = cookieSearch.trim().toLowerCase();
    if (!q) return cookiesList;
    return cookiesList.filter(
      (c) => c.domain.toLowerCase().includes(q) || c.name.toLowerCase().includes(q)
    );
  }, [cookiesList, cookieSearch]);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) || profiles[0];

  return (
    <div className="mx-auto max-w-6xl space-y-6 p-6">
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-5">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Profils Chrome & Comptes Web
          </h1>
          <p className="mt-1 text-sm text-slate-500">
            Créez des profils Chrome isolés pour séparer vos comptes Google, Gmail, Outlook ou
            Facebook, et gérez leurs cookies manuellement en toute sécurité.
          </p>
        </div>
        <Button onClick={() => onOpenInBrowser()}>
          <Globe className="h-4 w-4" />
          Ouvrir Chrome ({activeProfile?.name || 'Profil principal'})
        </Button>
      </div>

      {/* Création d'un nouveau profil isolé */}
      <form
        onSubmit={handleCreateProfile}
        className="rounded-xl border border-slate-200 bg-white p-5 space-y-4"
      >
        <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
          <Plus className="h-4 w-4 text-blue-600" />
          Nouveau profil Chrome isolé
        </div>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-12 items-end">
          <div className="md:col-span-6 space-y-1.5">
            <label className="text-xs font-medium text-slate-600">
              Nom du profil (ex. Gmail Pro, Personnel, Facebook)
            </label>
            <Input
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ex : Google Travail"
              maxLength={50}
            />
          </div>
          <div className="md:col-span-3 space-y-1.5">
            <label className="text-xs font-medium text-slate-600">Couleur repère</label>
            <div className="flex items-center gap-2 h-10">
              {PROFILE_COLORS.map((c) => (
                <button
                  key={c.value}
                  type="button"
                  title={c.label}
                  onClick={() => setNewColor(c.value)}
                  style={{ backgroundColor: c.value }}
                  className={`h-6 w-6 rounded-full cursor-pointer transition-transform ${
                    newColor === c.value ? 'ring-2 ring-offset-2 ring-slate-900 scale-110' : 'opacity-80 hover:opacity-100'
                  }`}
                />
              ))}
            </div>
          </div>
          <div className="md:col-span-3">
            <Button type="submit" disabled={creating} className="w-full">
              {creating ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Créer le profil
            </Button>
          </div>
        </div>
      </form>

      {/* Liste des profils Chrome de l'utilisateur */}
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-base font-semibold text-slate-900">
            Mes profils isolés ({profiles.length}/12)
          </h2>
          <div className="flex items-center gap-1.5 text-xs text-slate-500">
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            <span>Cloisonnés dans votre espace chiffré personnel</span>
          </div>
        </div>

        {loading ? (
          <div className="rounded-xl border border-slate-200 bg-white p-8 text-center text-sm text-slate-500">
            Chargement de vos profils Chrome...
          </div>
        ) : (
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
            {profiles.map((prof) => {
              const isAct = prof.id === activeProfileId;
              const isSwitching = switchingId === prof.id;
              return (
                <div
                  key={prof.id}
                  className={`flex flex-col justify-between rounded-xl border bg-white p-5 transition-colors ${
                    isAct ? 'border-blue-600 ring-1 ring-blue-600/20' : 'border-slate-200'
                  }`}
                >
                  <div className="space-y-3">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-center gap-3 min-w-0">
                        <div
                          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg text-white font-semibold text-sm"
                          style={{ backgroundColor: prof.color }}
                        >
                          {prof.name.slice(0, 2).toUpperCase()}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <p className="truncate text-sm font-semibold text-slate-900">
                              {prof.name}
                            </p>
                            {isAct && (
                              <span className="inline-flex items-center gap-1 text-[11px] font-semibold text-blue-700">
                                <CheckCircle2 className="h-3.5 w-3.5" />
                                Actif
                              </span>
                            )}
                          </div>
                          <p className="text-xs text-slate-500">
                            {formatBytes(prof.storageUsedBytes)} · Dernier accès :{' '}
                            {formatDateTimeFr(prof.lastUsedAt)}
                          </p>
                        </div>
                      </div>
                    </div>
                  </div>

                  <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3">
                    {isAct ? (
                      <Button
                        size="sm"
                        className="flex-1"
                        onClick={() => onOpenInBrowser()}
                      >
                        Ouvrir ce profil
                      </Button>
                    ) : (
                      <Button
                        size="sm"
                        variant="outline"
                        className="flex-1"
                        disabled={Boolean(switchingId)}
                        onClick={() => void handleActivateProfile(prof.id, true)}
                      >
                        {isSwitching ? (
                          <Loader2 className="h-3.5 w-3.5 animate-spin" />
                        ) : (
                          <UserCircle2 className="h-3.5 w-3.5" />
                        )}
                        Basculer & ouvrir
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="outline"
                      title="Gérer ou ajouter des cookies manuellement"
                      onClick={() => openCookieManager(prof)}
                    >
                      <Cookie className="h-3.5 w-3.5 text-slate-600" />
                      Cookies
                    </Button>
                    <Button
                      size="icon"
                      variant="ghost"
                      title="Renommer / couleur"
                      onClick={() => {
                        setEditingProfile(prof);
                        setEditName(prof.name);
                        setEditColor(prof.color);
                      }}
                    >
                      <Pencil className="h-3.5 w-3.5 text-slate-600" />
                    </Button>
                    {prof.id !== 'default' && (
                      <Button
                        size="icon"
                        variant="ghost"
                        title="Supprimer ce profil"
                        onClick={() => setDeletingProfile(prof)}
                      >
                        <Trash2 className="h-3.5 w-3.5 text-red-600" />
                      </Button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Comptes et services web du profil actif */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              Comptes & services web ({activeProfile?.name || 'Profil principal'})
            </h2>
            <p className="text-xs text-slate-500">
              {browserStatus === 'running'
                ? 'État détecté en direct à partir des cookies locaux de ce profil Chrome.'
                : 'Démarrez Chrome pour voir les sessions déjà connectées dans ce profil.'}
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {services.map((svc) => (
            <div
              key={svc.id}
              className="flex items-center justify-between rounded-lg border border-slate-200 p-3.5"
            >
              <div className="min-w-0">
                <p className="text-sm font-semibold text-slate-900">{svc.label}</p>
                <p
                  className={`text-xs font-medium ${
                    svc.connected ? 'text-emerald-700' : 'text-slate-500'
                  }`}
                >
                  {svc.connected ? 'Session active' : 'Non connecté'}
                </p>
              </div>
              <Button
                size="sm"
                variant={svc.connected ? 'outline' : 'default'}
                onClick={() => onOpenInBrowser(svc.url)}
              >
                {svc.connected ? 'Ouvrir' : 'Connecter'}
                <ExternalLink className="h-3.5 w-3.5" />
              </Button>
            </div>
          ))}
        </div>
      </div>

      {/* Gestionnaire de cookies (ajout manuel, import JSON, suppression protégée par mot de passe) */}
      <Dialog
        open={Boolean(cookieProfile)}
        onOpenChange={(o) => {
          if (!o) {
            setCookieProfile(null);
            setPasswordPrompt(null);
            setConfirmPassword('');
          }
        }}
      >
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <Cookie className="h-4 w-4 text-blue-600" />
              Cookies du profil « {cookieProfile?.name} »
            </DialogTitle>
            <DialogDescription>
              Ajoutez manuellement des cookies ou importez une session JSON. Toute suppression de
              cookies nécessite votre mot de passe Cloud Browser.
            </DialogDescription>
          </DialogHeader>

          <div className="flex items-center gap-1 border-b border-slate-200 pb-2">
            <button
              type="button"
              onClick={() => setCookieTab('add')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
                cookieTab === 'add' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Ajouter un cookie
            </button>
            <button
              type="button"
              onClick={() => setCookieTab('import')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
                cookieTab === 'import' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Importer JSON
            </button>
            <button
              type="button"
              onClick={() => setCookieTab('list')}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium cursor-pointer ${
                cookieTab === 'list' ? 'bg-blue-50 text-blue-700' : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              Cookies enregistrés ({cookiesList.length})
            </button>
          </div>

          {cookieTab === 'add' && (
            <form onSubmit={handleAddSingleCookie} className="space-y-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-700">Nom du cookie *</span>
                  <Input
                    value={cName}
                    onChange={(e) => setCName(e.target.value)}
                    placeholder="Ex : SID ou session_id"
                    required
                  />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-700">Domaine *</span>
                  <Input
                    value={cDomain}
                    onChange={(e) => setCDomain(e.target.value)}
                    placeholder="Ex : .google.com ou .facebook.com"
                    required
                  />
                </label>
              </div>
              <label className="block space-y-1">
                <span className="text-xs font-medium text-slate-700">Valeur</span>
                <textarea
                  value={cValue}
                  onChange={(e) => setCValue(e.target.value)}
                  rows={3}
                  placeholder="Collez la valeur du cookie..."
                  className="w-full rounded-lg border border-slate-200 bg-white p-2.5 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </label>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-700">Chemin (Path)</span>
                  <Input value={cPath} onChange={(e) => setCPath(e.target.value)} placeholder="/" />
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-700">SameSite</span>
                  <select
                    value={cSameSite}
                    onChange={(e) => setCSameSite(e.target.value as 'Lax' | 'Strict' | 'None')}
                    className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
                  >
                    <option value="Lax">Lax</option>
                    <option value="Strict">Strict</option>
                    <option value="None">None (Secure requis)</option>
                  </select>
                </label>
                <label className="space-y-1">
                  <span className="text-xs font-medium text-slate-700">Validité (jours)</span>
                  <Input
                    type="number"
                    min={0}
                    max={3650}
                    value={cDays}
                    onChange={(e) => setCDays(e.target.value)}
                    placeholder="30 (0 = session)"
                  />
                </label>
              </div>
              <div className="flex flex-wrap items-center gap-5 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cSecure || cSameSite === 'None'}
                    onChange={(e) => setCSecure(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  Secure (HTTPS uniquement)
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cHttpOnly}
                    onChange={(e) => setCHttpOnly(e.target.checked)}
                    className="h-4 w-4 rounded border-slate-300"
                  />
                  HttpOnly
                </label>
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" onClick={() => setCookieProfile(null)}>
                  Fermer
                </Button>
                <Button type="submit" disabled={addingCookie}>
                  {addingCookie ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                  Ajouter le cookie
                </Button>
              </div>
            </form>
          )}

          {cookieTab === 'import' && (
            <form onSubmit={handleImportJsonCookies} className="space-y-3">
              <p className="text-xs text-slate-500">
                Collez un tableau JSON exporté depuis Chrome (Cookie-Editor, EditThisCookie ou
                Playwright). Exemple :{' '}
                <code className="font-mono text-[11px] bg-slate-100 px-1 py-0.5 rounded">
                  {'[{"name":"SID","value":"...","domain":".google.com","path":"/","secure":true}]'}
                </code>
              </p>
              <textarea
                value={jsonInput}
                onChange={(e) => setJsonInput(e.target.value)}
                rows={7}
                placeholder='[{"name": "...", "value": "...", "domain": ".exemple.com", "path": "/", "secure": true}]'
                className="w-full rounded-lg border border-slate-200 bg-white p-3 font-mono text-xs text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              />
              <div className="flex justify-end gap-2">
                <Button type="button" variant="outline" onClick={() => setCookieProfile(null)}>
                  Fermer
                </Button>
                <Button type="submit" disabled={importingJson}>
                  {importingJson ? (
                    <Loader2 className="h-4 w-4 animate-spin" />
                  ) : (
                    <Plus className="h-4 w-4" />
                  )}
                  Importer les cookies JSON
                </Button>
              </div>
            </form>
          )}

          {cookieTab === 'list' && (
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="relative flex-1 min-w-[200px]">
                  <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                  <Input
                    value={cookieSearch}
                    onChange={(e) => setCookieSearch(e.target.value)}
                    placeholder="Filtrer par domaine ou nom..."
                    className="pl-9"
                  />
                </div>
                {cookiesList.length > 0 && (
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    onClick={() => {
                      setConfirmPassword('');
                      setPasswordPrompt({ mode: 'clear_all' });
                    }}
                  >
                    <KeyRound className="h-3.5 w-3.5" />
                    Vider tous les cookies...
                  </Button>
                )}
              </div>

              {passwordPrompt && (
                <form
                  onSubmit={handleConfirmProtectedDelete}
                  className="rounded-lg border border-red-200 bg-red-50 p-3.5 space-y-2.5"
                >
                  <p className="text-xs font-semibold text-red-900">
                    {passwordPrompt.mode === 'clear_all'
                      ? `Mot de passe requis pour effacer les ${cookiesList.length} cookie(s) de ce profil :`
                      : `Mot de passe requis pour supprimer le cookie « ${passwordPrompt.cookie.name} » (${passwordPrompt.cookie.domain}) :`}
                  </p>
                  <div className="flex flex-wrap items-center gap-2">
                    <Input
                      type="password"
                      autoComplete="current-password"
                      placeholder="Mot de passe du compte Cloud Browser"
                      value={confirmPassword}
                      onChange={(e) => setConfirmPassword(e.target.value)}
                      className="flex-1 bg-white"
                      required
                    />
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      disabled={verifyingPassword}
                      onClick={() => {
                        setPasswordPrompt(null);
                        setConfirmPassword('');
                      }}
                    >
                      Annuler
                    </Button>
                    <Button type="submit" size="sm" variant="destructive" disabled={verifyingPassword}>
                      {verifyingPassword ? 'Vérification...' : 'Confirmer'}
                    </Button>
                  </div>
                </form>
              )}

              <div className="max-h-72 overflow-y-auto divide-y divide-slate-200 rounded-lg border border-slate-200">
                {loadingCookies ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Lecture des cookies du profil...
                  </div>
                ) : filteredCookies.length === 0 ? (
                  <div className="p-6 text-center text-xs text-slate-500">
                    Aucun cookie enregistré pour ce filtre.
                  </div>
                ) : (
                  filteredCookies.map((c, idx) => {
                    const rowKey = `${c.domain}|${c.path}|${c.name}|${idx}`;
                    const isRevealed = Boolean(revealedCookies[rowKey]);
                    return (
                      <div key={rowKey} className="flex items-center justify-between gap-3 p-3 text-xs">
                        <div className="min-w-0 flex-1 space-y-0.5">
                          <div className="flex items-center gap-2">
                            <span className="font-semibold text-slate-900 truncate">{c.name}</span>
                            <span className="font-mono text-[11px] text-blue-700 truncate">
                              {c.domain}
                              {c.path}
                            </span>
                          </div>
                          <p className="font-mono text-[11px] text-slate-500 truncate">
                            {isRevealed ? c.value : '••••••••••••••••••••'}
                          </p>
                          <p className="text-[10px] text-slate-400">
                            SameSite: {c.sameSite} · {c.secure ? 'Secure' : 'Non-Secure'} ·{' '}
                            {c.httpOnly ? 'HttpOnly' : 'JS'}
                          </p>
                        </div>
                        <div className="flex items-center gap-1 shrink-0">
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            title={isRevealed ? 'Masquer' : 'Afficher la valeur'}
                            onClick={() =>
                              setRevealedCookies((prev) => ({ ...prev, [rowKey]: !isRevealed }))
                            }
                          >
                            {isRevealed ? (
                              <EyeOff className="h-3.5 w-3.5 text-slate-500" />
                            ) : (
                              <Eye className="h-3.5 w-3.5 text-slate-500" />
                            )}
                          </Button>
                          <Button
                            type="button"
                            size="icon"
                            variant="ghost"
                            title="Supprimer ce cookie (mot de passe requis)"
                            onClick={() => {
                              setConfirmPassword('');
                              setPasswordPrompt({ mode: 'delete_one', cookie: c });
                            }}
                          >
                            <Trash2 className="h-3.5 w-3.5 text-red-600" />
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>

      {/* Modal édition */}
      <Dialog open={Boolean(editingProfile)} onOpenChange={(o) => !o && setEditingProfile(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Modifier le profil Chrome</DialogTitle>
            <DialogDescription>
              Personnalisez le nom et la couleur repère de ce profil isolé.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleSaveEdit} className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700">Nom du profil</label>
              <Input value={editName} onChange={(e) => setEditName(e.target.value)} maxLength={50} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-slate-700">Couleur</label>
              <div className="flex items-center gap-2">
                {PROFILE_COLORS.map((c) => (
                  <button
                    key={c.value}
                    type="button"
                    onClick={() => setEditColor(c.value)}
                    style={{ backgroundColor: c.value }}
                    className={`h-6 w-6 rounded-full cursor-pointer ${
                      editColor === c.value ? 'ring-2 ring-offset-2 ring-slate-900' : 'opacity-80'
                    }`}
                  />
                ))}
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <Button type="button" variant="outline" onClick={() => setEditingProfile(null)}>
                Annuler
              </Button>
              <Button type="submit" disabled={savingEdit}>
                Enregistrer
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Modal suppression */}
      <Dialog open={Boolean(deletingProfile)} onOpenChange={(o) => !o && setDeletingProfile(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Supprimer « {deletingProfile?.name} » ?</DialogTitle>
            <DialogDescription>
              Les cookies, sessions Google/Outlook/Facebook et onglets enregistrés dans ce profil
              seront définitivement supprimés. Votre profil principal reste intact.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="outline" onClick={() => setDeletingProfile(null)}>
              Annuler
            </Button>
            <Button variant="destructive" onClick={() => void handleConfirmDelete()}>
              Supprimer ce profil
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
