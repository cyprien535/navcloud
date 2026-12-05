import React, { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  Laptop,
  RotateCcw,
  ShieldAlert,
  Smartphone,
  Tablet,
  Trash2,
} from 'lucide-react';
import { toast } from 'sonner';
import { APP_CONFIG } from '../../config/appConfig';
import { apiRequest } from '../../lib/apiClient';
import { getSupabaseClient } from '../../lib/supabaseClient';
import { formatBytes, formatDateTimeFr } from '../../lib/utils';
import type {
  BrowserSettings,
  DeviceItem,
  StorageBackupItem,
  UserProfile,
} from '../../types/cloudBrowser';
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

interface SettingsPageProps {
  profile: UserProfile | null;
  settings: BrowserSettings | null;
  currentDeviceId: string | null;
  onRefreshAll: () => void;
  onAccountDeleted: () => void;
}

type ConfirmAction =
  | null
  | 'clear_history'
  | 'clear_bookmarks'
  | 'delete_profile'
  | 'delete_account';

export function SettingsPage({
  profile,
  settings,
  currentDeviceId,
  onRefreshAll,
  onAccountDeleted,
}: SettingsPageProps) {
  const [fullName, setFullName] = useState(profile?.full_name || '');
  const [newEmail, setNewEmail] = useState(profile?.email || '');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');

  const [homepageUrl, setHomepageUrl] = useState(settings?.homepage_url || APP_CONFIG.defaultHomepage);
  const [searchEngine, setSearchEngine] = useState<BrowserSettings['search_engine']>(
    settings?.search_engine || 'google'
  );
  const [recordHistory, setRecordHistory] = useState(settings?.record_history ?? true);
  const [cookiePolicy, setCookiePolicy] = useState<BrowserSettings['cookie_policy']>(
    settings?.cookie_policy || 'standard'
  );
  const [maxDownloadMb, setMaxDownloadMb] = useState(settings?.max_download_size_mb ?? 250);

  const [devices, setDevices] = useState<DeviceItem[]>([]);
  const [backups, setBackups] = useState<StorageBackupItem[]>([]);
  const [savingAccount, setSavingAccount] = useState(false);
  const [savingPrefs, setSavingPrefs] = useState(false);
  const [creatingBackup, setCreatingBackup] = useState(false);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [dangerProcessing, setDangerProcessing] = useState(false);
  const [clearCookiesOpen, setClearCookiesOpen] = useState(false);
  const [clearCookiesPassword, setClearCookiesPassword] = useState('');
  const [clearingCookies, setClearingCookies] = useState(false);

  useEffect(() => {
    if (profile) {
      setFullName(profile.full_name || '');
      setNewEmail(profile.email || '');
    }
    if (settings) {
      setHomepageUrl(settings.homepage_url);
      setSearchEngine(settings.search_engine);
      setRecordHistory(settings.record_history);
      setCookiePolicy(settings.cookie_policy);
      setMaxDownloadMb(settings.max_download_size_mb);
    }
  }, [profile, settings]);

  const loadDevicesAndBackups = useCallback(async () => {
    try {
      const [devRes, bkpRes] = await Promise.all([
        apiRequest<{ devices: DeviceItem[] }>('/api/devices'),
        apiRequest<{ backups: StorageBackupItem[] }>('/api/backups'),
      ]);
      setDevices(devRes.devices);
      setBackups(bkpRes.backups);
    } catch {
      // Ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadDevicesAndBackups();
  }, [loadDevicesAndBackups]);

  const handleSaveProfileAndAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingAccount(true);
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ fullName }),
      });

      const supabase = getSupabaseClient();
      if (supabase) {
        if (newEmail.trim() && newEmail.trim() !== profile?.email) {
          const { error } = await supabase.auth.updateUser({ email: newEmail.trim() });
          if (error) throw error;
          toast.info('Un e-mail de confirmation a été envoyé à votre nouvelle adresse.');
        }

        if (newPassword) {
          if (newPassword.length < 8) {
            throw new Error('Le nouveau mot de passe doit contenir au moins 8 caractères.');
          }
          if (newPassword !== confirmPassword) {
            throw new Error('Les mots de passe ne correspondent pas.');
          }
          const { error } = await supabase.auth.updateUser({ password: newPassword });
          if (error) throw error;
          setNewPassword('');
          setConfirmPassword('');
          toast.success('Mot de passe mis à jour.');
        }
      }

      onRefreshAll();
      toast.success('Informations du compte enregistrées.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur mise à jour compte.');
    } finally {
      setSavingAccount(false);
    }
  };

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingPrefs(true);
    try {
      await apiRequest('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({
          homepageUrl,
          searchEngine,
          recordHistory,
          cookiePolicy,
          maxDownloadSizeMb: Number(maxDownloadMb),
        }),
      });
      onRefreshAll();
      toast.success('Préférences de navigation enregistrées.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur sauvegarde préférences.');
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleRevokeDevice = async (deviceId: string) => {
    try {
      await apiRequest(`/api/devices/${encodeURIComponent(deviceId)}/revoke`, {
        method: 'POST',
      });
      await loadDevicesAndBackups();
      toast.success('Appareil déconnecté et révoqué.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur révocation appareil.');
    }
  };

  const handleClearCookiesConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!clearCookiesPassword) {
      toast.error('Veuillez saisir votre mot de passe.');
      return;
    }
    setClearingCookies(true);
    try {
      await apiRequest('/api/browser/clear-cookies', {
        method: 'POST',
        body: JSON.stringify({ password: clearCookiesPassword }),
      });
      setClearCookiesOpen(false);
      setClearCookiesPassword('');
      toast.success('Cookies du navigateur Chrome supprimés.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Mot de passe incorrect ou erreur.');
    } finally {
      setClearingCookies(false);
    }
  };

  const handleCreateBackup = async () => {
    setCreatingBackup(true);
    try {
      await apiRequest('/api/backups', { method: 'POST' });
      await loadDevicesAndBackups();
      toast.success('Sauvegarde chiffrée (AES-256-GCM) créée.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Échec de la sauvegarde.');
    } finally {
      setCreatingBackup(false);
    }
  };

  const handleRestoreBackup = async (backupId: string) => {
    try {
      await apiRequest(`/api/backups/${encodeURIComponent(backupId)}/restore`, {
        method: 'POST',
      });
      toast.success('Profil restauré depuis la sauvegarde chiffrée.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Échec de la restauration.');
    }
  };

  const executeDangerAction = async () => {
    if (!confirmAction) return;
    setDangerProcessing(true);
    try {
      if (confirmAction === 'clear_history') {
        await apiRequest('/api/history?period=all', { method: 'DELETE' });
        toast.success('Tout l’historique a été supprimé.');
      } else if (confirmAction === 'clear_bookmarks') {
        await apiRequest('/api/bookmarks', { method: 'DELETE' });
        toast.success('Tous les favoris ont été supprimés.');
      } else if (confirmAction === 'delete_profile') {
        await apiRequest('/api/profile', { method: 'DELETE' });
        toast.success('Profil Chromium réinitialisé et données locales effacées.');
      } else if (confirmAction === 'delete_account') {
        await apiRequest('/api/account', { method: 'DELETE' });
        toast.success('Votre compte et votre profil navigateur ont été supprimés.');
        setConfirmAction(null);
        onAccountDeleted();
        return;
      }
      setConfirmAction(null);
      onRefreshAll();
      await loadDevicesAndBackups();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Opération impossible.');
    } finally {
      setDangerProcessing(false);
    }
  };

  const dangerCopy: Record<Exclude<ConfirmAction, null>, { title: string; desc: string }> = {
    clear_history: {
      title: 'Supprimer tout l’historique ?',
      desc: 'Cette action efface définitivement toutes les URL visitées enregistrées dans votre compte.',
    },
    clear_bookmarks: {
      title: 'Supprimer tous les favoris ?',
      desc: 'Tous vos favoris enregistrés seront définitivement supprimés sur l’ensemble de vos appareils.',
    },
    delete_profile: {
      title: 'Supprimer le profil navigateur ?',
      desc: 'Votre session Chromium sera arrêtée, les cookies, onglets ouverts, fichiers locaux et sauvegardes seront effacés.',
    },
    delete_account: {
      title: 'Supprimer définitivement votre compte ?',
      desc: 'Toutes vos données, votre profil Chromium, votre historique, vos favoris et vos téléchargements seront irréversiblement détruits.',
    },
  };

  return (
    <div className="mx-auto max-w-4xl space-y-8 p-6 lg:p-8">
      <div className="border-b border-slate-200 pb-5 space-y-1">
        <h1 className="text-2xl font-bold tracking-tight text-slate-900">
          Paramètres & Confidentialité
        </h1>
        <p className="text-sm text-slate-500">
          Gérez votre identité, vos appareils connectés, les préférences Chromium et vos sauvegardes.
        </p>
      </div>

      {/* Compte et sécurité */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <h2 className="text-base font-semibold text-slate-900">Compte personnel</h2>
        <form onSubmit={handleSaveProfileAndAuth} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Nom complet</span>
              <Input
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Votre nom"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Adresse e-mail</span>
              <Input
                type="email"
                value={newEmail}
                onChange={(e) => setNewEmail(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Nouveau mot de passe</span>
              <Input
                type="password"
                placeholder="Laisser vide pour ne pas changer"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">
                Confirmer le mot de passe
              </span>
              <Input
                type="password"
                placeholder="Confirmation"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
              />
            </label>
          </div>
          <div className="flex justify-end">
            <Button type="submit" disabled={savingAccount}>
              {savingAccount ? 'Enregistrement...' : 'Mettre à jour le compte'}
            </Button>
          </div>
        </form>
      </section>

      {/* Préférences du navigateur */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
        <h2 className="text-base font-semibold text-slate-900">Préférences de navigation</h2>
        <form onSubmit={handleSavePreferences} className="space-y-4">
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Page d’accueil</span>
              <Input
                type="url"
                value={homepageUrl}
                onChange={(e) => setHomepageUrl(e.target.value)}
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Moteur de recherche</span>
              <select
                value={searchEngine}
                onChange={(e) =>
                  setSearchEngine(e.target.value as BrowserSettings['search_engine'])
                }
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                {APP_CONFIG.searchEngines.map((eng) => (
                  <option key={eng.id} value={eng.id}>
                    {eng.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">Politique de cookies</span>
              <select
                value={cookiePolicy}
                onChange={(e) =>
                  setCookiePolicy(e.target.value as BrowserSettings['cookie_policy'])
                }
                className="h-10 w-full rounded-lg border border-slate-200 bg-white px-3 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600"
              >
                <option value="standard">Standard (sessions persistantes complètes)</option>
                <option value="block_third_party">Bloquer les cookies tiers</option>
              </select>
            </label>
            <label className="block space-y-1.5">
              <span className="text-sm font-medium text-slate-700">
                Limite par téléchargement (Mo)
              </span>
              <Input
                type="number"
                min={10}
                max={2048}
                value={maxDownloadMb}
                onChange={(e) => setMaxDownloadMb(Number(e.target.value))}
              />
            </label>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 border-t border-slate-100 pt-4">
            <div className="flex items-center gap-3">
              <Switch checked={recordHistory} onCheckedChange={setRecordHistory} />
              <span className="text-sm text-slate-700">
                Enregistrer l’historique de navigation
              </span>
            </div>

            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                onClick={() => {
                  setClearCookiesPassword('');
                  setClearCookiesOpen(true);
                }}
              >
                Vider les cookies Chrome...
              </Button>
              <Button type="submit" disabled={savingPrefs}>
                {savingPrefs ? 'Sauvegarde...' : 'Enregistrer les préférences'}
              </Button>
            </div>
          </div>
        </form>
      </section>

      {/* Appareils connectés */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="space-y-1">
          <h2 className="text-base font-semibold text-slate-900">Appareils autorisés</h2>
          <p className="text-xs text-slate-500">
            Tous ces appareils accèdent à votre unique profil Chromium. Révoquez un appareil pour
            lui couper l’accès.
          </p>
        </div>

        <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
          {devices.length === 0 ? (
            <p className="p-4 text-xs text-slate-500">Aucun appareil enregistré.</p>
          ) : (
            devices.map((dev) => {
              const Icon =
                dev.device_type === 'mobile'
                  ? Smartphone
                  : dev.device_type === 'tablet'
                    ? Tablet
                    : Laptop;
              const isCurrent = dev.id === currentDeviceId;
              return (
                <div
                  key={dev.id}
                  className="flex items-center justify-between gap-4 px-4 py-3 text-sm"
                >
                  <div className="flex items-center gap-3 min-w-0">
                    <Icon className="h-4 w-4 text-slate-500 shrink-0" />
                    <div className="min-w-0">
                      <p className="font-medium text-slate-900 truncate">
                        {dev.device_name}
                        {isCurrent && (
                          <span className="ml-2 text-xs font-normal text-blue-600">
                            · Appareil actuel
                          </span>
                        )}
                      </p>
                      <p className="text-xs text-slate-500 font-mono tabular-nums">
                        Dernière activité : {formatDateTimeFr(dev.last_seen_at)}
                        {dev.is_revoked ? ' · Révoqué' : ''}
                      </p>
                    </div>
                  </div>
                  {!dev.is_revoked && !isCurrent && (
                    <Button
                      size="sm"
                      variant="outline"
                      onClick={() => void handleRevokeDevice(dev.id)}
                    >
                      Déconnecter
                    </Button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </section>

      {/* Sauvegardes chiffrées */}
      <section className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="space-y-1">
            <h2 className="text-base font-semibold text-slate-900">
              Sauvegardes chiffrées du profil
            </h2>
            <p className="text-xs text-slate-500">
              Archives chiffrées en AES-256-GCM avec vérification d’intégrité SHA-256.
            </p>
          </div>
          <Button variant="outline" onClick={() => void handleCreateBackup()} disabled={creatingBackup}>
            <Archive className="h-4 w-4" />
            {creatingBackup ? 'Création...' : 'Créer une sauvegarde'}
          </Button>
        </div>

        {backups.length > 0 && (
          <div className="divide-y divide-slate-200 rounded-lg border border-slate-200">
            {backups.map((b) => (
              <div
                key={b.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-xs"
              >
                <div className="space-y-0.5 min-w-0">
                  <p className="font-mono font-medium text-slate-900">{b.backup_file_name}</p>
                  <p className="text-slate-500 font-mono tabular-nums">
                    {formatDateTimeFr(b.created_at)} · {formatBytes(b.size_bytes)} · SHA-256{' '}
                    {b.checksum_sha256.slice(0, 12)}
                  </p>
                </div>
                <Button
                  size="sm"
                  variant="outline"
                  onClick={() => void handleRestoreBackup(b.id)}
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Restaurer
                </Button>
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Zone de suppression définitive */}
      <section className="rounded-xl border border-red-200 bg-white p-6 space-y-4">
        <div className="flex items-center gap-2 text-red-700">
          <ShieldAlert className="h-5 w-5" />
          <h2 className="text-base font-semibold">Suppression des données et du compte</h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <Button
            variant="outline"
            className="justify-start text-red-700 border-red-200 hover:bg-red-50"
            onClick={() => setConfirmAction('clear_history')}
          >
            <Trash2 className="h-4 w-4" />
            Supprimer tout l’historique
          </Button>
          <Button
            variant="outline"
            className="justify-start text-red-700 border-red-200 hover:bg-red-50"
            onClick={() => setConfirmAction('clear_bookmarks')}
          >
            <Trash2 className="h-4 w-4" />
            Supprimer tous les favoris
          </Button>
          <Button
            variant="outline"
            className="justify-start text-red-700 border-red-200 hover:bg-red-50"
            onClick={() => setConfirmAction('delete_profile')}
          >
            <Trash2 className="h-4 w-4" />
            Supprimer le profil navigateur
          </Button>
          <Button
            variant="destructive"
            className="justify-start"
            onClick={() => setConfirmAction('delete_account')}
          >
            <Trash2 className="h-4 w-4" />
            Supprimer définitivement le compte
          </Button>
        </div>
      </section>

      <Dialog open={confirmAction !== null} onOpenChange={(open) => !open && setConfirmAction(null)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>{confirmAction ? dangerCopy[confirmAction].title : ''}</DialogTitle>
            <DialogDescription>
              {confirmAction ? dangerCopy[confirmAction].desc : ''}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2 pt-2">
            <Button
              variant="outline"
              disabled={dangerProcessing}
              onClick={() => setConfirmAction(null)}
            >
              Annuler
            </Button>
            <Button
              variant="destructive"
              disabled={dangerProcessing}
              onClick={() => void executeDangerAction()}
            >
              {dangerProcessing ? 'Suppression...' : 'Confirmer définitivement'}
            </Button>
          </div>
        </DialogContent>
      </Dialog>

      {/* Confirmation par mot de passe pour vider les cookies */}
      <Dialog
        open={clearCookiesOpen}
        onOpenChange={(open) => {
          if (!open) {
            setClearCookiesOpen(false);
            setClearCookiesPassword('');
          }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Confirmer avec votre mot de passe</DialogTitle>
            <DialogDescription>
              La suppression des cookies déconnecte vos sessions (Gmail, Outlook, Facebook, etc.).
              Saisissez votre mot de passe de connexion Cloud Browser pour continuer.
            </DialogDescription>
          </DialogHeader>
          <form onSubmit={handleClearCookiesConfirm} className="space-y-4">
            <label className="block space-y-1.5">
              <span className="text-xs font-medium text-slate-700">Mot de passe du compte</span>
              <Input
                type="password"
                autoComplete="current-password"
                placeholder="Saisissez votre mot de passe"
                value={clearCookiesPassword}
                onChange={(e) => setClearCookiesPassword(e.target.value)}
                required
              />
            </label>
            <div className="flex justify-end gap-2">
              <Button
                type="button"
                variant="outline"
                disabled={clearingCookies}
                onClick={() => {
                  setClearCookiesOpen(false);
                  setClearCookiesPassword('');
                }}
              >
                Annuler
              </Button>
              <Button type="submit" variant="destructive" disabled={clearingCookies}>
                {clearingCookies ? 'Vérification...' : 'Vider tous les cookies'}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
