import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Globe,
  Hand,
  Laptop,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Plus,
  RotateCw,
  Search,
  Star,
  Square,
  User,
  X,
  AlertTriangle,
} from 'lucide-react';
import { toast } from 'sonner';
import { APP_CONFIG, resolveNavigationInput } from '../../config/appConfig';
import { apiRequest, getActiveAccessToken } from '../../lib/apiClient';
import { getOrCreateDeviceIdentity } from '../../lib/supabaseClient';
import type {
  BookmarkItem,
  BrowserSettings,
  BrowserTab,
  ChromeSubProfileItem,
  DeviceItem,
  UserProfile,
} from '../../types/cloudBrowser';
import { Button } from '../../components/ui/button';

interface BrowserWorkspaceProps {
  profile: UserProfile | null;
  settings: BrowserSettings | null;
  currentDevice: DeviceItem | null;
  bookmarks: BookmarkItem[];
  pendingOpenUrl: string | null;
  onClearPendingUrl: () => void;
  onBookmarksChanged: () => void;
  onOpenDashboard: () => void;
  onOpenProfiles: () => void;
  onOpenSettings: () => void;
  onLogout: () => void;
}

export function BrowserWorkspace({
  profile,
  settings,
  currentDevice,
  bookmarks,
  pendingOpenUrl,
  onClearPendingUrl,
  onBookmarksChanged,
  onOpenDashboard,
  onOpenProfiles,
  onOpenSettings,
  onLogout,
}: BrowserWorkspaceProps) {
  const [tabs, setTabs] = useState<BrowserTab[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [addressInput, setAddressInput] = useState('');
  const [isEditingUrl, setIsEditingUrl] = useState(false);
  const [browserStatus, setBrowserStatus] = useState<'connecting' | 'running' | 'stopped' | 'error'>(
    'connecting'
  );
  const [wsConnected, setWsConnected] = useState(false);
  const [errorBanner, setErrorBanner] = useState<string | null>(null);
  const [controllerDeviceId, setControllerDeviceId] = useState<string | null>(null);
  const [connectedDevices, setConnectedDevices] = useState<
    Array<{ deviceId: string; deviceName: string; deviceType: string }>
  >([]);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [userMenuOpen, setUserMenuOpen] = useState(false);
  const [profileMenuOpen, setProfileMenuOpen] = useState(false);
  const [chromeProfiles, setChromeProfiles] = useState<ChromeSubProfileItem[]>([]);
  const [activeProfileId, setActiveProfileId] = useState<string>('default');
  const [switchingProfile, setSwitchingProfile] = useState(false);
  const [mobileTabsOpen, setMobileTabsOpen] = useState(false);
  const [remoteViewport, setRemoteViewport] = useState({ width: 1280, height: 800 });

  const containerRef = useRef<HTMLDivElement | null>(null);
  const viewportBoxRef = useRef<HTMLDivElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wsRef = useRef<WebSocket | null>(null);
  const lastTouchYRef = useRef<number | null>(null);

  const localDeviceIdentity = useMemo(() => getOrCreateDeviceIdentity(), []);
  const myDeviceId = currentDevice?.id || localDeviceIdentity.deviceFingerprint;
  const hasControl = !controllerDeviceId || controllerDeviceId === myDeviceId;

  const activeTab = useMemo(
    () => tabs.find((t) => t.id === activeTabId) || tabs.find((t) => t.isActive) || tabs[0] || null,
    [tabs, activeTabId]
  );

  const activeBookmark = useMemo(() => {
    if (!activeTab?.url) return null;
    return bookmarks.find((b) => b.url === activeTab.url) || null;
  }, [bookmarks, activeTab?.url]);

  useEffect(() => {
    if (!isEditingUrl && activeTab?.url) {
      setAddressInput(activeTab.url === 'about:blank' ? '' : activeTab.url);
    }
  }, [activeTab?.url, isEditingUrl]);

  const loadChromeProfiles = useCallback(async () => {
    try {
      const res = await apiRequest<{
        activeProfileId: string;
        profiles: ChromeSubProfileItem[];
      }>('/api/chrome-profiles');
      setChromeProfiles(res.profiles);
      setActiveProfileId(res.activeProfileId);
    } catch {
      // Ignore transient error
    }
  }, []);

  useEffect(() => {
    void loadChromeProfiles();
  }, [loadChromeProfiles]);

  const activeChromeProfile = useMemo(
    () => chromeProfiles.find((p) => p.id === activeProfileId) || chromeProfiles[0] || null,
    [chromeProfiles, activeProfileId]
  );

  const drawFrameToCanvas = useCallback((base64Data: string, width: number, height: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const img = new Image();
    img.onload = () => {
      if (canvas.width !== width || canvas.height !== height) {
        canvas.width = width;
        canvas.height = height;
      }
      ctx.drawImage(img, 0, 0, width, height);
    };
    img.src = `data:image/jpeg;base64,${base64Data}`;
  }, []);

  const connectStream = useCallback(async () => {
    setBrowserStatus('connecting');
    setErrorBanner(null);

    try {
      await apiRequest('/api/browser/start', {
        method: 'POST',
        body: JSON.stringify({ deviceId: myDeviceId }),
      });

      const token = await getActiveAccessToken();
      if (!token) {
        setBrowserStatus('error');
        setErrorBanner('Session expirée. Veuillez vous reconnecter.');
        return;
      }

      if (wsRef.current) {
        wsRef.current.close();
      }

      const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const params = new URLSearchParams({
        token,
        deviceId: myDeviceId,
        deviceName: currentDevice?.device_name || localDeviceIdentity.deviceName,
        deviceType: currentDevice?.device_type || localDeviceIdentity.deviceType,
      });

      const ws = new WebSocket(`${protocol}//${window.location.host}/ws/browser?${params.toString()}`);
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        setBrowserStatus('running');
        // Ajuster la résolution initiale au conteneur disponible
        if (viewportBoxRef.current) {
          const rect = viewportBoxRef.current.getBoundingClientRect();
          if (rect.width > 200 && rect.height > 200) {
            ws.send(
              JSON.stringify({
                type: 'viewport:resize',
                width: Math.round(rect.width),
                height: Math.round(rect.height),
              })
            );
          }
        }
      };

      ws.onmessage = (event) => {
        try {
          const msg = JSON.parse(event.data as string) as {
            type: string;
            data?: string;
            metadata?: { deviceWidth?: number; deviceHeight?: number };
            tabs?: BrowserTab[];
            activeTabId?: string | null;
            controllerDeviceId?: string | null;
            connectedDevices?: Array<{ deviceId: string; deviceName: string; deviceType: string }>;
            download?: { fileName: string; sizeBytes?: number; error?: string };
            error?: string;
            viewport?: { width: number; height: number };
          };

          if (msg.type === 'frame' && msg.data) {
            const w = msg.metadata?.deviceWidth || remoteViewport.width;
            const h = msg.metadata?.deviceHeight || remoteViewport.height;
            setRemoteViewport({ width: w, height: h });
            drawFrameToCanvas(msg.data, w, h);
          } else if (msg.type === 'session:init') {
            setTabs(msg.tabs || []);
            setActiveTabId(msg.activeTabId || null);
            setControllerDeviceId(msg.controllerDeviceId || null);
            setConnectedDevices(msg.connectedDevices || []);
            if (msg.viewport) setRemoteViewport(msg.viewport);
            setBrowserStatus('running');
            void loadChromeProfiles();
          } else if (msg.type === 'tabs:update') {
            setTabs(msg.tabs || []);
            if (msg.activeTabId !== undefined) setActiveTabId(msg.activeTabId);
          } else if (msg.type === 'control:changed') {
            setControllerDeviceId(msg.controllerDeviceId || null);
            setConnectedDevices(msg.connectedDevices || []);
          } else if (msg.type === 'download:started' && msg.download) {
            toast.info(`Téléchargement démarré : ${msg.download.fileName}`);
          } else if (msg.type === 'download:completed' && msg.download) {
            toast.success(`Téléchargement terminé : ${msg.download.fileName}`);
          } else if (msg.type === 'download:failed' && msg.download) {
            toast.error(`Échec téléchargement (${msg.download.fileName}) : ${msg.download.error || ''}`);
          } else if (msg.type === 'session:stopped') {
            setBrowserStatus('stopped');
          } else if (msg.type === 'error') {
            setErrorBanner(msg.error || 'Erreur du navigateur distant.');
            setBrowserStatus('error');
          }
        } catch {
          // Ignore malformed WS messages
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
      };
    } catch (err) {
      setBrowserStatus('error');
      setErrorBanner(err instanceof Error ? err.message : 'Impossible de démarrer Chromium.');
    }
  }, [
    currentDevice?.device_name,
    currentDevice?.device_type,
    drawFrameToCanvas,
    localDeviceIdentity.deviceName,
    localDeviceIdentity.deviceType,
    myDeviceId,
    remoteViewport.height,
    remoteViewport.width,
  ]);

  useEffect(() => {
    void connectStream();
    return () => {
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Si l'utilisateur clique sur un favori ou un élément d'historique depuis une autre page
  useEffect(() => {
    if (pendingOpenUrl && browserStatus === 'running') {
      const targetUrl = pendingOpenUrl;
      onClearPendingUrl();
      void apiRequest('/api/browser/tabs', {
        method: 'POST',
        body: JSON.stringify({ url: targetUrl }),
      }).catch((err) => {
        toast.error(err instanceof Error ? err.message : 'Impossible d’ouvrir le lien.');
      });
    }
  }, [pendingOpenUrl, browserStatus, onClearPendingUrl]);

  // Synchronisation automatique de la taille du viewport distant
  useEffect(() => {
    const el = viewportBoxRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const w = Math.round(entry.contentRect.width);
      const h = Math.round(entry.contentRect.height);
      if (w < 320 || h < 320) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (wsRef.current?.readyState === WebSocket.OPEN && hasControl) {
          wsRef.current.send(JSON.stringify({ type: 'viewport:resize', width: w, height: h }));
        }
      }, 250);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      if (timer) clearTimeout(timer);
    };
  }, [hasControl]);

  const sendWs = (payload: Record<string, unknown>) => {
    if (wsRef.current?.readyState === WebSocket.OPEN) {
      wsRef.current.send(JSON.stringify(payload));
    }
  };

  const toCanvasCoords = (clientX: number, clientY: number) => {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    const scaleX = canvas.width / Math.max(1, rect.width);
    const scaleY = canvas.height / Math.max(1, rect.height);
    return {
      x: Math.max(0, Math.round((clientX - rect.left) * scaleX)),
      y: Math.max(0, Math.round((clientY - rect.top) * scaleY)),
    };
  };

  const handleMouseEvent = (
    eventType: 'mousePressed' | 'mouseReleased' | 'mouseMoved',
    e: React.MouseEvent<HTMLCanvasElement>
  ) => {
    if (!hasControl || browserStatus !== 'running') return;
    if (eventType === 'mousePressed') {
      canvasRef.current?.focus();
    }
    const { x, y } = toCanvasCoords(e.clientX, e.clientY);
    const button = e.button === 2 ? 'right' : e.button === 1 ? 'middle' : 'left';
    sendWs({
      type: 'input:mouse',
      eventType,
      x,
      y,
      button,
      clickCount: eventType === 'mousePressed' && e.detail >= 2 ? 2 : 1,
    });
  };

  const handleWheel = (e: React.WheelEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running') return;
    const { x, y } = toCanvasCoords(e.clientX, e.clientY);
    sendWs({
      type: 'input:wheel',
      x,
      y,
      deltaX: Math.round(e.deltaX),
      deltaY: Math.round(e.deltaY),
    });
  };

  const handleTouchStart = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running' || e.touches.length === 0) return;
    const touch = e.touches[0];
    lastTouchYRef.current = touch.clientY;
    const { x, y } = toCanvasCoords(touch.clientX, touch.clientY);
    sendWs({ type: 'input:mouse', eventType: 'mouseMoved', x, y, button: 'left' });
    sendWs({ type: 'input:mouse', eventType: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  };

  const handleTouchMove = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running' || e.touches.length === 0) return;
    const touch = e.touches[0];
    if (lastTouchYRef.current !== null) {
      const dy = lastTouchYRef.current - touch.clientY;
      lastTouchYRef.current = touch.clientY;
      const { x, y } = toCanvasCoords(touch.clientX, touch.clientY);
      sendWs({ type: 'input:wheel', x, y, deltaX: 0, deltaY: Math.round(dy * 1.5) });
    }
  };

  const handleTouchEnd = (e: React.TouchEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running') return;
    lastTouchYRef.current = null;
    const touch = e.changedTouches[0];
    if (!touch) return;
    const { x, y } = toCanvasCoords(touch.clientX, touch.clientY);
    sendWs({ type: 'input:mouse', eventType: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running') return;
    if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === 'v') {
      return; // Laisser onPaste gérer le presse-papiers
    }
    e.preventDefault();
    const isAltGraph = e.getModifierState('AltGraph') || (e.ctrlKey && e.altKey);
    const printable =
      e.key.length === 1 && !e.metaKey && (!(e.ctrlKey && !e.altKey) || isAltGraph);

    // Pour les combinaisons AltGr/Option produisant un caractère (ex. @, €, # sur AZERTY/Mac),
    // envoyer le texte directement garantit une saisie exacte dans Gmail et les formulaires.
    if (printable && (isAltGraph || e.altKey)) {
      sendWs({ type: 'input:text', text: e.key });
      return;
    }

    const modifiers =
      (e.altKey ? 1 : 0) | (e.ctrlKey ? 2 : 0) | (e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
    sendWs({
      type: 'input:key',
      eventType: 'keyDown',
      key: e.key,
      code: e.code,
      text: printable ? e.key : undefined,
      keyCode: e.keyCode,
      modifiers,
    });
  };

  const handleKeyUp = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running') return;
    e.preventDefault();
    sendWs({
      type: 'input:key',
      eventType: 'keyUp',
      key: e.key,
      code: e.code,
      keyCode: e.keyCode,
    });
  };

  const handlePaste = (e: React.ClipboardEvent<HTMLCanvasElement>) => {
    if (!hasControl || browserStatus !== 'running') return;
    const text = e.clipboardData.getData('text');
    if (text) {
      e.preventDefault();
      sendWs({ type: 'input:text', text });
    }
  };

  const handleNavigateSubmit = async (e?: React.FormEvent) => {
    if (e) e.preventDefault();
    setErrorBanner(null);
    const targetUrl = resolveNavigationInput(addressInput, settings?.search_engine || 'google');
    setIsEditingUrl(false);
    try {
      await apiRequest('/api/browser/navigate', {
        method: 'POST',
        body: JSON.stringify({ url: targetUrl, tabId: activeTab?.id, deviceId: myDeviceId }),
      });
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Erreur de navigation.';
      setErrorBanner(msg);
      toast.error(msg);
    }
  };

  const handleCreateTab = async () => {
    try {
      await apiRequest('/api/browser/tabs', {
        method: 'POST',
        body: JSON.stringify({ url: settings?.homepage_url || APP_CONFIG.defaultHomepage }),
      });
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Impossible d’ouvrir un onglet.');
    }
  };

  const handleActivateTab = async (tabId: string) => {
    setMobileTabsOpen(false);
    await apiRequest(`/api/browser/tabs/${encodeURIComponent(tabId)}/activate`, {
      method: 'POST',
    }).catch(() => {});
  };

  const handleCloseTab = async (e: React.MouseEvent, tabId: string) => {
    e.stopPropagation();
    await apiRequest(`/api/browser/tabs/${encodeURIComponent(tabId)}`, {
      method: 'DELETE',
    }).catch(() => {});
  };

  const handleToggleBookmark = async () => {
    if (!activeTab?.url || activeTab.url === 'about:blank') return;
    try {
      if (activeBookmark) {
        await apiRequest(`/api/bookmarks/${encodeURIComponent(activeBookmark.id)}`, {
          method: 'DELETE',
        });
        toast.success('Favori retiré.');
      } else {
        await apiRequest('/api/bookmarks', {
          method: 'POST',
          body: JSON.stringify({
            title: activeTab.title || activeTab.url,
            url: activeTab.url,
            faviconUrl: activeTab.faviconUrl,
          }),
        });
        toast.success('Page ajoutée aux favoris.');
      }
      onBookmarksChanged();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Erreur favoris.');
    }
  };

  const handleClaimControl = async () => {
    try {
      await apiRequest('/api/browser/claim-control', {
        method: 'POST',
        body: JSON.stringify({ deviceId: myDeviceId }),
      });
      toast.success('Contrôle de la session transféré sur cet appareil.');
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Impossible de prendre le contrôle.');
    }
  };

  const handleStopBrowser = async () => {
    await apiRequest('/api/browser/stop', { method: 'POST' }).catch(() => {});
    setBrowserStatus('stopped');
    toast.info('Navigateur arrêté. Vos onglets et sessions restent sauvegardés.');
  };

  const toggleFullscreen = async () => {
    if (!containerRef.current) return;
    if (!document.fullscreenElement) {
      await containerRef.current.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      await document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  };

  return (
    <div ref={containerRef} className="flex h-full flex-col bg-slate-100">
      {/* Barre d'onglets */}
      <div className="flex items-center justify-between border-b border-slate-200 bg-slate-100 px-2 pt-1.5 gap-2">
        <div className="flex flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
          {tabs.map((tab) => {
            const isActive = tab.id === (activeTab?.id || activeTabId);
            return (
              <button
                key={tab.id}
                type="button"
                onClick={() => void handleActivateTab(tab.id)}
                className={`group flex h-9 min-w-[140px] max-w-[220px] items-center justify-between gap-2 rounded-t-lg border-x border-t px-3 text-xs font-medium transition-colors shrink-0 cursor-pointer ${
                  isActive
                    ? 'border-slate-200 bg-white text-slate-900'
                    : 'border-transparent bg-slate-100 text-slate-600 hover:bg-slate-200/70'
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {tab.isLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-blue-600 shrink-0" />
                  ) : tab.faviconUrl ? (
                    <img
                      src={tab.faviconUrl}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="h-3.5 w-3.5 rounded-xs shrink-0"
                      onError={(e) => {
                        (e.currentTarget as HTMLImageElement).style.display = 'none';
                      }}
                    />
                  ) : (
                    <Globe className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                  )}
                  <span className="truncate">{tab.title || 'Nouvel onglet'}</span>
                </div>
                <span
                  role="button"
                  tabIndex={0}
                  aria-label="Fermer l’onglet"
                  onClick={(e) => void handleCloseTab(e, tab.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      void handleCloseTab(e as unknown as React.MouseEvent, tab.id);
                    }
                  }}
                  className="rounded p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 shrink-0"
                >
                  <X className="h-3 w-3" />
                </span>
              </button>
            );
          })}
          <button
            type="button"
            onClick={() => void handleCreateTab()}
            title="Nouvel onglet"
            aria-label="Nouvel onglet"
            className="flex h-8 w-8 items-center justify-center rounded-md text-slate-600 hover:bg-slate-200 shrink-0 cursor-pointer"
          >
            <Plus className="h-4 w-4" />
          </button>
        </div>

        {/* Statut connexion temps réel (uniquement pour flux WebSocket réel) */}
        <div className="hidden sm:flex items-center gap-2 px-2 pb-1 text-xs text-slate-500 whitespace-nowrap shrink-0">
          <span
            className={`inline-block h-2 w-2 rounded-full ${
              wsConnected && browserStatus === 'running' ? 'bg-green-600' : 'bg-slate-400'
            }`}
          />
          <span>{wsConnected ? 'Flux Chrome en direct' : 'Hors ligne'}</span>
        </div>
      </div>

      {/* Barre d'outils supérieure du navigateur */}
      <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 bg-white px-3 py-2">
        <div className="flex items-center gap-1 shrink-0">
          <Button
            size="icon"
            variant="ghost"
            title="Précédent"
            aria-label="Précédent"
            disabled={!hasControl || browserStatus !== 'running'}
            onClick={() => void apiRequest('/api/browser/back', { method: 'POST' })}
          >
            <ArrowLeft className="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title="Suivant"
            aria-label="Suivant"
            disabled={!hasControl || browserStatus !== 'running'}
            onClick={() => void apiRequest('/api/browser/forward', { method: 'POST' })}
          >
            <ArrowRight className="h-4 w-4" />
          </Button>
          <Button
            size="icon"
            variant="ghost"
            title="Actualiser"
            aria-label="Actualiser"
            disabled={!hasControl || browserStatus !== 'running'}
            onClick={() => void apiRequest('/api/browser/reload', { method: 'POST' })}
          >
            <RotateCw className={`h-4 w-4 ${activeTab?.isLoading ? 'animate-spin text-blue-600' : ''}`} />
          </Button>
        </div>

        {/* Barre d'adresse */}
        <form onSubmit={handleNavigateSubmit} className="flex flex-1 min-w-[200px] items-center gap-1.5">
          <div className="relative flex-1">
            <Lock className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
            <input
              type="text"
              value={addressInput}
              onFocus={(e) => {
                setIsEditingUrl(true);
                e.target.select();
              }}
              onBlur={() => setIsEditingUrl(false)}
              onChange={(e) => setAddressInput(e.target.value)}
              placeholder="Saisissez une adresse web ou effectuez une recherche..."
              className="h-9 w-full rounded-lg border border-slate-200 bg-slate-50 pl-9 pr-10 font-mono text-xs text-slate-900 placeholder:font-sans placeholder:text-slate-400 focus:bg-white focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
            <button
              type="submit"
              aria-label="Rechercher ou ouvrir l’URL"
              title="Aller à l’adresse"
              className="absolute right-1.5 top-1.5 rounded p-1 text-slate-500 hover:bg-slate-200 hover:text-slate-900 cursor-pointer"
            >
              <Search className="h-3.5 w-3.5" />
            </button>
          </div>
        </form>

        {/* Actions droite */}
        <div className="flex items-center gap-1.5 shrink-0">
          <Button
            size="icon"
            variant="ghost"
            title={activeBookmark ? 'Retirer des favoris' : 'Ajouter aux favoris'}
            aria-label="Favori"
            onClick={() => void handleToggleBookmark()}
          >
            <Star
              className={`h-4 w-4 ${activeBookmark ? 'fill-blue-600 text-blue-600' : 'text-slate-500'}`}
            />
          </Button>

          <Button
            size="icon"
            variant="ghost"
            title={isFullscreen ? 'Quitter le plein écran' : 'Plein écran'}
            aria-label="Plein écran"
            onClick={() => void toggleFullscreen()}
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>

          {!hasControl && browserStatus === 'running' && (
            <Button size="sm" onClick={() => void handleClaimControl()}>
              <Hand className="h-3.5 w-3.5" />
              Prendre le contrôle
            </Button>
          )}

          {browserStatus === 'running' && (
            <Button size="sm" variant="outline" onClick={() => void handleStopBrowser()}>
              <Square className="h-3.5 w-3.5" />
              <span className="hidden md:inline">Arrêter</span>
            </Button>
          )}

          {/* Sélecteur rapide de profil Chrome isolé */}
          <div className="relative">
            <Button
              size="sm"
              variant="outline"
              aria-label="Profils Chrome"
              onClick={() => {
                setProfileMenuOpen((v) => !v);
                setUserMenuOpen(false);
              }}
              className="gap-2"
            >
              <span
                className="h-2.5 w-2.5 rounded-full shrink-0"
                style={{ backgroundColor: activeChromeProfile?.color || '#2563eb' }}
              />
              <span className="hidden md:inline max-w-[110px] truncate text-xs">
                {activeChromeProfile?.name || 'Profil principal'}
              </span>
            </Button>
            {profileMenuOpen && (
              <div className="absolute right-0 top-11 z-40 w-64 rounded-xl border border-slate-200 bg-white p-1.5 shadow-md space-y-1">
                <div className="px-3 py-1.5 border-b border-slate-100">
                  <p className="text-xs font-semibold text-slate-900">Profils Chrome isolés</p>
                  <p className="text-[11px] text-slate-500">
                    Basculez entre vos sessions Google/Outlook/Facebook
                  </p>
                </div>
                <div className="max-h-48 overflow-y-auto space-y-0.5">
                  {chromeProfiles.map((prof) => (
                    <button
                      key={prof.id}
                      type="button"
                      disabled={switchingProfile}
                      onClick={async () => {
                        if (prof.id === activeProfileId) {
                          setProfileMenuOpen(false);
                          return;
                        }
                        setSwitchingProfile(true);
                        try {
                          await apiRequest(
                            `/api/chrome-profiles/${encodeURIComponent(prof.id)}/activate`,
                            { method: 'POST' }
                          );
                          setActiveProfileId(prof.id);
                          setProfileMenuOpen(false);
                          toast.success(`Profil « ${prof.name} » activé.`);
                          void loadChromeProfiles();
                        } catch (err) {
                          toast.error(
                            err instanceof Error ? err.message : 'Changement de profil impossible.'
                          );
                        } finally {
                          setSwitchingProfile(false);
                        }
                      }}
                      className={`flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-xs font-medium cursor-pointer ${
                        prof.id === activeProfileId
                          ? 'bg-blue-50 text-blue-700'
                          : 'text-slate-700 hover:bg-slate-100'
                      }`}
                    >
                      <span className="flex items-center gap-2 truncate">
                        <span
                          className="h-2.5 w-2.5 rounded-full shrink-0"
                          style={{ backgroundColor: prof.color }}
                        />
                        <span className="truncate">{prof.name}</span>
                      </span>
                      {prof.id === activeProfileId && (
                        <span className="text-[10px] font-semibold">Actif</span>
                      )}
                    </button>
                  ))}
                </div>
                <div className="border-t border-slate-100 pt-1">
                  <button
                    type="button"
                    onClick={() => {
                      setProfileMenuOpen(false);
                      onOpenProfiles();
                    }}
                    className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-blue-700 hover:bg-blue-50 cursor-pointer"
                  >
                    Gérer les profils & comptes...
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Menu utilisateur rapide */}
          <div className="relative">
            <Button
              size="icon"
              variant="outline"
              aria-label="Menu utilisateur"
              onClick={() => {
                setUserMenuOpen((v) => !v);
                setProfileMenuOpen(false);
              }}
            >
              <User className="h-4 w-4" />
            </Button>
            {userMenuOpen && (
              <div className="absolute right-0 top-11 z-40 w-56 rounded-xl border border-slate-200 bg-white p-1.5 shadow-md">
                <div className="px-3 py-2 border-b border-slate-100">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {profile?.full_name || 'Compte'}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate">{profile?.email}</p>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onOpenDashboard();
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Tableau de bord
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onOpenProfiles();
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Profils Chrome & comptes
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onOpenSettings();
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-slate-700 hover:bg-slate-100 cursor-pointer"
                >
                  Paramètres
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setUserMenuOpen(false);
                    onLogout();
                  }}
                  className="w-full rounded-lg px-3 py-2 text-left text-xs font-medium text-red-600 hover:bg-red-50 cursor-pointer"
                >
                  Déconnexion
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* Bandeau multi-appareils ou erreur réseau */}
      {!hasControl && browserStatus === 'running' && (
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900">
          <div className="flex items-center gap-2">
            <Laptop className="h-4 w-4 text-amber-700 shrink-0" />
            <span>
              Session en mode observation · Un autre appareil ({connectedDevices.length} connecté(s))
              pilote actuellement ce navigateur.
            </span>
          </div>
          <Button size="sm" onClick={() => void handleClaimControl()}>
            Transférer le contrôle ici
          </Button>
        </div>
      )}

      {(errorBanner || activeTab?.errorMessage) && (
        <div className="flex items-center justify-between gap-3 border-b border-red-200 bg-red-50 px-4 py-2 text-xs text-red-800">
          <div className="flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 text-red-600 shrink-0" />
            <span>{errorBanner || activeTab?.errorMessage}</span>
          </div>
          <button
            type="button"
            onClick={() => setErrorBanner(null)}
            className="text-red-700 hover:underline cursor-pointer"
          >
            Fermer
          </button>
        </div>
      )}

      {/* Tiroir mobile optionnel si beaucoup d'onglets */}
      {mobileTabsOpen && (
        <div className="border-b border-slate-200 bg-white p-2 sm:hidden">
          {tabs.map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => void handleActivateTab(t.id)}
              className="flex w-full items-center justify-between rounded-md px-3 py-2 text-xs text-slate-700 hover:bg-slate-100"
            >
              <span className="truncate">{t.title}</span>
            </button>
          ))}
        </div>
      )}

      {/* Zone de navigation Chromium distante */}
      <div
        ref={viewportBoxRef}
        className="relative flex-1 overflow-hidden bg-slate-900 flex items-center justify-center"
      >
        {browserStatus === 'connecting' && (
          <div className="flex flex-col items-center gap-3 text-slate-200">
            <Loader2 className="h-7 w-7 animate-spin text-blue-500" />
            <p className="text-sm font-medium">Démarrage de votre environnement Chromium isolé...</p>
          </div>
        )}

        {browserStatus === 'stopped' && (
          <div className="flex flex-col items-center gap-4 rounded-xl border border-slate-700 bg-slate-800 p-8 text-center text-white max-w-md mx-4">
            <Globe className="h-8 w-8 text-blue-400" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Navigateur arrêté</h2>
              <p className="text-xs text-slate-300">
                Votre profil, vos onglets et vos sessions restent conservés dans votre espace
                persistant.
              </p>
            </div>
            <Button onClick={() => void connectStream()}>Relancer mon navigateur</Button>
          </div>
        )}

        {browserStatus === 'error' && (
          <div className="flex flex-col items-center gap-4 rounded-xl border border-red-800 bg-slate-800 p-8 text-center text-white max-w-md mx-4">
            <AlertTriangle className="h-8 w-8 text-red-400" />
            <div className="space-y-1">
              <h2 className="text-base font-semibold">Connexion interrompue</h2>
              <p className="text-xs text-slate-300">{errorBanner}</p>
            </div>
            <Button onClick={() => void connectStream()}>Réessayer</Button>
          </div>
        )}

        <canvas
          ref={canvasRef}
          tabIndex={0}
          onContextMenu={(e) => e.preventDefault()}
          onMouseMove={(e) => handleMouseEvent('mouseMoved', e)}
          onMouseDown={(e) => handleMouseEvent('mousePressed', e)}
          onMouseUp={(e) => handleMouseEvent('mouseReleased', e)}
          onWheel={handleWheel}
          onTouchStart={handleTouchStart}
          onTouchMove={handleTouchMove}
          onTouchEnd={handleTouchEnd}
          onKeyDown={handleKeyDown}
          onKeyUp={handleKeyUp}
          onPaste={handlePaste}
          className={`h-full w-full object-contain outline-none ${
            browserStatus === 'running' ? 'block' : 'hidden'
          } ${hasControl ? 'cursor-default' : 'cursor-not-allowed'}`}
        />
      </div>
    </div>
  );
}
