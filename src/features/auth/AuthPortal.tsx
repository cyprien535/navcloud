import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Eye,
  EyeOff,
  Globe,
  KeyRound,
  Lock,
  Mail,
  ShieldCheck,
  User,
} from 'lucide-react';
import { APP_CONFIG } from '../../config/appConfig';
import { getSupabaseClient, isSupabaseClientConfigured } from '../../lib/supabaseClient';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

type AuthMode = 'login' | 'setup_primary' | 'forgot' | 'reset';

interface ConfigStatusResponse {
  supabaseConfigured: boolean;
  hasServiceRole: boolean;
  appName: string;
  singleUserMode?: boolean;
  hasPrimaryUser?: boolean;
}

interface AuthPortalProps {
  initialMode?: 'login' | 'reset';
  onAuthenticated: () => void;
}

export function AuthPortal({ initialMode = 'login', onAuthenticated }: AuthPortalProps) {
  const [mode, setMode] = useState<AuthMode>(initialMode);
  const [statusLoading, setStatusLoading] = useState(initialMode !== 'reset');
  const [hasPrimaryUser, setHasPrimaryUser] = useState(true);
  const [hasServiceRole, setHasServiceRole] = useState(true);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);

  const supabaseConfigured = isSupabaseClientConfigured();
  const supabase = getSupabaseClient();

  useEffect(() => {
    if (initialMode === 'reset') {
      setMode('reset');
      setStatusLoading(false);
      return;
    }

    let cancelled = false;
    fetch('/api/config/status')
      .then((res) => res.json() as Promise<ConfigStatusResponse>)
      .then((data) => {
        if (cancelled) return;
        const primaryExists = Boolean(data.hasPrimaryUser);
        const serviceRole = Boolean(data.hasServiceRole);
        setHasPrimaryUser(primaryExists);
        setHasServiceRole(serviceRole);
        if (!primaryExists && serviceRole) {
          setMode('setup_primary');
        } else {
          setMode('login');
        }
      })
      .catch(() => {
        if (!cancelled) {
          setHasPrimaryUser(true);
          setMode('login');
        }
      })
      .finally(() => {
        if (!cancelled) {
          setStatusLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [initialMode]);

  const handlePrimaryUnlock = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    setInfo(null);

    if (!password) {
      setError('Veuillez saisir le mot de passe principal.');
      return;
    }

    setLoading(true);
    try {
      if (hasPrimaryUser && hasServiceRole) {
        const res = await fetch('/api/auth/primary-login', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ password }),
        });
        const payload = (await res.json().catch(() => ({}))) as {
          error?: string;
          code?: string;
          session?: { access_token: string; refresh_token: string };
        };

        if (!res.ok) {
          if (payload.code === 'NO_PRIMARY_USER') {
            setHasPrimaryUser(false);
            setMode('setup_primary');
          }
          throw new Error(payload.error || 'Mot de passe principal incorrect.');
        }

        if (!payload.session?.access_token || !payload.session?.refresh_token) {
          throw new Error('Session invalide reçue du serveur.');
        }

        const { error: sessionErr } = await supabase.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token,
        });
        if (sessionErr) throw sessionErr;
        onAuthenticated();
        return;
      }

      // Repli si service_role absent
      const { data, error: authErr } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (authErr) throw authErr;
      if (data.session) {
        onAuthenticated();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Mot de passe incorrect.');
    } finally {
      setLoading(false);
    }
  };

  const handleSetupPrimary = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    setInfo(null);

    if (!fullName.trim()) {
      setError('Veuillez saisir le nom de l’utilisateur principal.');
      return;
    }
    if (password.length < 8) {
      setError('Le mot de passe doit contenir au moins 8 caractères.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }

    setLoading(true);
    try {
      const res = await fetch('/api/auth/register-primary', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: fullName.trim(),
          email: email.trim(),
          password,
        }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        error?: string;
        code?: string;
        requiresLogin?: boolean;
        session?: { access_token: string; refresh_token: string };
      };

      if (!res.ok) {
        if (payload.code === 'PRIMARY_USER_EXISTS') {
          setHasPrimaryUser(true);
          setMode('login');
        }
        throw new Error(payload.error || 'Impossible d’initialiser le compte principal.');
      }

      if (payload.session?.access_token && payload.session?.refresh_token) {
        const { error: sessionErr } = await supabase.auth.setSession({
          access_token: payload.session.access_token,
          refresh_token: payload.session.refresh_token,
        });
        if (sessionErr) throw sessionErr;
        onAuthenticated();
        return;
      }

      setHasPrimaryUser(true);
      setMode('login');
      setInfo('Utilisateur principal créé. Saisissez votre mot de passe pour entrer.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erreur lors de la création.');
    } finally {
      setLoading(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    setInfo(null);
    setLoading(true);
    try {
      const { error: resetErr } = await supabase.auth.resetPasswordForEmail(email.trim(), {
        redirectTo: `${window.location.origin}/?mode=reset`,
      });
      if (resetErr) throw resetErr;
      setInfo('Si cette adresse correspond à l’utilisateur principal, un lien a été envoyé.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible d’envoyer l’e-mail.');
    } finally {
      setLoading(false);
    }
  };

  const handleResetPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!supabase) return;
    setError(null);
    setInfo(null);
    if (password.length < 8) {
      setError('Le nouveau mot de passe doit contenir au moins 8 caractères.');
      return;
    }
    if (password !== confirmPassword) {
      setError('Les deux mots de passe ne correspondent pas.');
      return;
    }
    setLoading(true);
    try {
      const { error: updErr } = await supabase.auth.updateUser({ password });
      if (updErr) throw updErr;
      setInfo('Mot de passe principal mis à jour.');
      setTimeout(() => onAuthenticated(), 800);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Impossible de mettre à jour le mot de passe.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      <header className="border-b border-slate-200 bg-white">
        <div className="mx-auto flex max-w-5xl items-center justify-between gap-4 px-6 py-4">
          <div className="flex items-center gap-2.5">
            <Globe className="h-5 w-5 text-blue-600" />
            <span className="text-lg font-bold tracking-tight text-slate-900">
              {APP_CONFIG.appName}
            </span>
          </div>
          <div className="flex items-center gap-2 text-xs font-medium text-slate-500">
            <ShieldCheck className="h-4 w-4 text-blue-600" />
            <span>Accès privé · Utilisateur principal unique</span>
          </div>
        </div>
      </header>

      <main className="mx-auto flex w-full max-w-md flex-1 items-center justify-center px-6 py-12">
        <div className="w-full rounded-xl border border-slate-200 bg-white p-6 sm:p-8 shadow-xs">
          {!supabaseConfigured ? (
            <div className="space-y-4">
              <div className="flex items-start gap-3">
                <ShieldCheck className="h-5 w-5 text-blue-600 shrink-0 mt-0.5" />
                <div className="space-y-1">
                  <h1 className="text-lg font-semibold text-slate-900">
                    Configuration Supabase requise
                  </h1>
                  <p className="text-sm text-slate-600">
                    Renseignez les clés Supabase pour activer l’accès sécurisé :
                  </p>
                </div>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs text-slate-700 space-y-1.5">
                <div>VITE_SUPABASE_URL=...</div>
                <div>VITE_SUPABASE_ANON_KEY=...</div>
                <div>SUPABASE_SERVICE_ROLE_KEY=...</div>
              </div>
            </div>
          ) : statusLoading ? (
            <div className="py-10 text-center text-sm text-slate-500">
              Vérification de l’accès principal...
            </div>
          ) : (
            <>
              {mode === 'login' && (
                <form onSubmit={handlePrimaryUnlock} className="space-y-5">
                  <div className="space-y-2 text-center">
                    <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-blue-50 text-blue-600">
                      <KeyRound className="h-6 w-6" />
                    </div>
                    <h1 className="text-xl font-semibold text-slate-900">
                      Accès {APP_CONFIG.appName}
                    </h1>
                    <p className="text-sm text-slate-500">
                      Entrez le mot de passe de l’utilisateur principal pour déverrouiller le
                      navigateur.
                    </p>
                  </div>

                  {error && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}
                  {info && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-sm text-blue-700">
                      <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{info}</span>
                    </div>
                  )}

                  <div className="space-y-4">
                    {(!hasPrimaryUser || !hasServiceRole) && (
                      <label className="block space-y-1.5">
                        <span className="text-sm font-medium text-slate-700">
                          E-mail de l’utilisateur principal
                        </span>
                        <div className="relative">
                          <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                          <Input
                            type="email"
                            required
                            autoComplete="email"
                            className="pl-9"
                            placeholder="principal@exemple.com"
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                          />
                        </div>
                      </label>
                    )}

                    <label className="block space-y-1.5">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-medium text-slate-700">
                          Mot de passe principal
                        </span>
                        <button
                          type="button"
                          onClick={() => {
                            setError(null);
                            setInfo(null);
                            setMode('forgot');
                          }}
                          className="text-xs font-medium text-blue-600 hover:underline cursor-pointer"
                        >
                          Mot de passe oublié ?
                        </button>
                      </div>
                      <div className="relative">
                        <Lock className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                        <Input
                          type={showPassword ? 'text' : 'password'}
                          required
                          autoFocus
                          autoComplete="current-password"
                          className="pl-9 pr-10"
                          placeholder="Saisissez le mot de passe"
                          value={password}
                          onChange={(e) => setPassword(e.target.value)}
                        />
                        <button
                          type="button"
                          aria-label="Afficher ou masquer le mot de passe"
                          onClick={() => setShowPassword((v) => !v)}
                          className="absolute right-2.5 top-2.5 p-1 text-slate-400 hover:text-slate-600 cursor-pointer"
                        >
                          {showPassword ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                        </button>
                      </div>
                    </label>
                  </div>

                  <Button type="submit" className="w-full" disabled={loading}>
                    {loading ? 'Vérification...' : 'Déverrouiller'}
                  </Button>

                  <p className="text-center text-xs text-slate-400">
                    Cet espace n’accepte aucun autre compte utilisateur.
                  </p>
                </form>
              )}

              {mode === 'setup_primary' && (
                <form onSubmit={handleSetupPrimary} className="space-y-5">
                  <div className="space-y-1">
                    <h1 className="text-xl font-semibold text-slate-900">
                      Créer l’utilisateur principal
                    </h1>
                    <p className="text-sm text-slate-500">
                      Cet unique compte contrôlera toute l’application. Aucune autre inscription ne
                      sera possible ensuite.
                    </p>
                  </div>

                  {error && (
                    <div className="flex items-start gap-2.5 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                      <AlertCircle className="h-4 w-4 shrink-0 mt-0.5" />
                      <span>{error}</span>
                    </div>
                  )}

                  <div className="space-y-3.5">
                    <label className="block space-y-1.5">
                      <span className="text-sm font-medium text-slate-700">Nom complet</span>
                      <div className="relative">
                        <User className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                        <Input
                          type="text"
                          required
                          autoComplete="name"
                          className="pl-9"
                          placeholder="Propriétaire"
                          value={fullName}
                          onChange={(e) => setFullName(e.target.value)}
                        />
                      </div>
                    </label>

                    <label className="block space-y-1.5">
                      <span className="text-sm font-medium text-slate-700">Adresse e-mail</span>
                      <div className="relative">
                        <Mail className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                        <Input
                          type="email"
                          required
                          autoComplete="email"
                          className="pl-9"
                          placeholder="vous@exemple.com"
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                        />
                      </div>
                    </label>

                    <label className="block space-y-1.5">
                      <span className="text-sm font-medium text-slate-700">
                        Mot de passe principal
                      </span>
                      <Input
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="Minimum 8 caractères"
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>

                    <label className="block space-y-1.5">
                      <span className="text-sm font-medium text-slate-700">
                        Confirmation du mot de passe
                      </span>
                      <Input
                        type="password"
                        required
                        minLength={8}
                        autoComplete="new-password"
                        placeholder="Confirmez le mot de passe"
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                      />
                    </label>
                  </div>

                  <Button type="submit" className="w-full" disabled={loading}>
                    {loading ? 'Initialisation...' : 'Activer l’utilisateur principal'}
                  </Button>
                </form>
              )}

              {mode === 'forgot' && (
                <form onSubmit={handleForgotPassword} className="space-y-5">
                  <div className="space-y-1">
                    <h1 className="text-xl font-semibold text-slate-900">
                      Récupération du mot de passe
                    </h1>
                    <p className="text-sm text-slate-500">
                      Saisissez l’adresse e-mail associée à l’utilisateur principal.
                    </p>
                  </div>

                  {error && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                      {error}
                    </div>
                  )}
                  {info && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-sm text-blue-700">
                      {info}
                    </div>
                  )}

                  <label className="block space-y-1.5">
                    <span className="text-sm font-medium text-slate-700">Adresse e-mail</span>
                    <Input
                      type="email"
                      required
                      placeholder="principal@exemple.com"
                      value={email}
                      onChange={(e) => setEmail(e.target.value)}
                    />
                  </label>

                  <Button type="submit" className="w-full" disabled={loading}>
                    {loading ? 'Envoi en cours...' : 'Envoyer le lien de réinitialisation'}
                  </Button>

                  <button
                    type="button"
                    onClick={() => {
                      setError(null);
                      setInfo(null);
                      setMode('login');
                    }}
                    className="block w-full text-center text-sm font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
                  >
                    Retour au verrouillage
                  </button>
                </form>
              )}

              {mode === 'reset' && (
                <form onSubmit={handleResetPassword} className="space-y-5">
                  <div className="space-y-1">
                    <h1 className="text-xl font-semibold text-slate-900">
                      Nouveau mot de passe principal
                    </h1>
                    <p className="text-sm text-slate-500">
                      Définissez le nouveau mot de passe de l’utilisateur principal.
                    </p>
                  </div>

                  {error && (
                    <div className="rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-sm text-red-700">
                      {error}
                    </div>
                  )}
                  {info && (
                    <div className="rounded-lg border border-blue-200 bg-blue-50 px-3.5 py-2.5 text-sm text-blue-700">
                      {info}
                    </div>
                  )}

                  <div className="space-y-3.5">
                    <label className="block space-y-1.5">
                      <span className="text-sm font-medium text-slate-700">
                        Nouveau mot de passe
                      </span>
                      <Input
                        type="password"
                        required
                        minLength={8}
                        value={password}
                        onChange={(e) => setPassword(e.target.value)}
                      />
                    </label>
                    <label className="block space-y-1.5">
                      <span className="text-sm font-medium text-slate-700">Confirmation</span>
                      <Input
                        type="password"
                        required
                        minLength={8}
                        value={confirmPassword}
                        onChange={(e) => setConfirmPassword(e.target.value)}
                      />
                    </label>
                  </div>

                  <Button type="submit" className="w-full" disabled={loading}>
                    {loading ? 'Mise à jour...' : 'Enregistrer le mot de passe'}
                  </Button>
                </form>
              )}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
