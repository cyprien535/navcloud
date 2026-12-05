import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import type { BrowserContext, CDPSession, Page } from 'playwright';
import type { WebSocket } from 'ws';
import {
  cleanStaleChromiumLocks,
  ensureUserStorageDirectories,
  getUserStoragePaths,
  loadChromeProfilesRegistry,
  sanitizeProfileId,
  setActiveChromeSubProfile,
} from '../storage/profileStorage.ts';
import { validatePublicNavigationUrl } from '../common/ssrf.ts';
import { resolveInsideUserDir } from '../common/pathSafety.ts';

export interface PersistedTabState {
  id: string;
  url: string;
  title: string;
  faviconUrl: string | null;
  isActive: boolean;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  errorMessage?: string | null;
}

export interface BrowserClientConnection {
  ws: WebSocket;
  deviceId: string;
  deviceName: string;
  deviceType: 'desktop' | 'mobile' | 'tablet';
}

export interface BrowserPersistenceHooks {
  onTabsChanged?: (userId: string, tabs: PersistedTabState[]) => Promise<void>;
  onHistoryVisit?: (
    userId: string,
    entry: { url: string; title: string; faviconUrl: string | null }
  ) => Promise<void>;
  onDownloadEvent?: (
    userId: string,
    dl: {
      id: string;
      fileName: string;
      relativePath: string;
      sourceUrl: string;
      mimeType: string;
      sizeBytes: number;
      receivedBytes: number;
      status: 'in_progress' | 'completed' | 'failed' | 'cancelled';
    }
  ) => Promise<void>;
  onStatusChanged?: (
    userId: string,
    status: 'running' | 'stopped',
    controllerDeviceId: string | null
  ) => Promise<void>;
}

interface ManagedTab {
  id: string;
  page: Page;
  url: string;
  title: string;
  faviconUrl: string | null;
  isLoading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  errorMessage: string | null;
  lastRecordedUrl: string;
  cdpUaSession: CDPSession | null;
}

interface UserBrowserInstance {
  userId: string;
  profileId: string;
  context: BrowserContext;
  tabs: Map<string, ManagedTab>;
  activeTabId: string | null;
  cdpSession: CDPSession | null;
  screencastActive: boolean;
  clients: Set<BrowserClientConnection>;
  controllerDeviceId: string | null;
  viewport: { width: number; height: number };
  maxDownloadSizeBytes: number;
  lastActivityAt: number;
  stopping: boolean;
  internalNewPageDepth: number;
}

async function loadPlaywrightChromium() {
  if (process.env.VERCEL === '1' && !process.env.CHROMIUM_EXECUTABLE_PATH?.trim()) {
    throw new Error(
      'Le moteur Chrome en direct nécessite un serveur Node.js/Docker (VPS, Railway ou Render) ; les fonctions serverless Vercel ne maintiennent pas de navigateur actif.'
    );
  }
  const pkg = 'playwright';
  const pw = (await import(/* @vite-ignore */ pkg)) as typeof import('playwright');
  return pw.chromium;
}

function resolveChromiumBinary(
  playwrightChromium?: { executablePath: () => string }
): { executablePath: string | undefined; isHeadlessShell: boolean } {
  const candidates = [
    process.env.CHROMIUM_EXECUTABLE_PATH?.trim(),
    '/usr/bin/google-chrome',
    '/usr/bin/google-chrome-stable',
    '/opt/google/chrome/chrome',
    (() => {
      try {
        return playwrightChromium?.executablePath();
      } catch {
        return undefined;
      }
    })(),
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/ms-playwright/chrome-headless-shell-linux64/chrome-headless-shell',
  ].filter((c): c is string => Boolean(c));

  for (const candidate of candidates) {
    if (fsSync.existsSync(candidate)) {
      const isHeadlessShell = path.basename(candidate).includes('headless-shell');
      return { executablePath: candidate, isHeadlessShell };
    }
  }
  return { executablePath: undefined, isHeadlessShell: false };
}

function resolveChromiumExecutablePath(): string | undefined {
  return resolveChromiumBinary().executablePath;
}

interface DesktopBrowserIdentity {
  userAgent: string;
  majorVersion: string;
  fullVersion: string;
  secChUa: string;
}

let cachedBrowserIdentity: DesktopBrowserIdentity | null = null;

function resolveDesktopBrowserIdentity(executablePath?: string): DesktopBrowserIdentity {
  if (cachedBrowserIdentity) return cachedBrowserIdentity;
  let majorVersion = '135';
  let fullVersion = '135.0.0.0';
  if (executablePath) {
    try {
      const output = execFileSync(executablePath, ['--version'], {
        encoding: 'utf8',
        timeout: 3000,
      });
      const match = output.match(/(\d+)\.(\d+\.\d+\.\d+)/);
      if (match?.[1]) {
        majorVersion = match[1];
        fullVersion = `${match[1]}.${match[2]}`;
      }
    } catch {
      // Fallback version
    }
  }
  cachedBrowserIdentity = {
    userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${majorVersion}.0.0.0 Safari/537.36`,
    majorVersion,
    fullVersion,
    secChUa: `"Google Chrome";v="${majorVersion}", "Chromium";v="${majorVersion}", "Not(A:Brand";v="24"`,
  };
  return cachedBrowserIdentity;
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

function sanitizeDownloadFilename(rawName: string): string {
  const base = path.basename(rawName || 'telechargement').replace(/[^\w.\-()\s]/g, '_').trim();
  return base || `fichier-${Date.now()}`;
}

function faviconForUrl(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return `${parsed.origin}/favicon.ico`;
    }
  } catch {
    // Ignore
  }
  return null;
}

export class BrowserManager {
  private instances = new Map<string, UserBrowserInstance>();
  private launching = new Map<string, Promise<UserBrowserInstance>>();
  private hooks: BrowserPersistenceHooks = {};

  public setHooks(hooks: BrowserPersistenceHooks): void {
    this.hooks = hooks;
  }

  public isRunning(userId: string): boolean {
    return this.instances.has(userId);
  }

  public getStatus(userId: string): {
    status: 'running' | 'stopped';
    activeProfileId: string | null;
    controllerDeviceId: string | null;
    connectedDevices: Array<{ deviceId: string; deviceName: string; deviceType: string }>;
    tabs: PersistedTabState[];
    activeTabId: string | null;
    viewport: { width: number; height: number };
  } {
    const inst = this.instances.get(userId);
    if (!inst) {
      return {
        status: 'stopped',
        activeProfileId: null,
        controllerDeviceId: null,
        connectedDevices: [],
        tabs: [],
        activeTabId: null,
        viewport: { width: 1280, height: 800 },
      };
    }

    return {
      status: 'running',
      activeProfileId: inst.profileId,
      controllerDeviceId: inst.controllerDeviceId,
      connectedDevices: Array.from(inst.clients).map((c) => ({
        deviceId: c.deviceId,
        deviceName: c.deviceName,
        deviceType: c.deviceType,
      })),
      tabs: this.serializeTabs(inst),
      activeTabId: inst.activeTabId,
      viewport: inst.viewport,
    };
  }

  private serializeTabs(inst: UserBrowserInstance): PersistedTabState[] {
    return Array.from(inst.tabs.values()).map((t) => ({
      id: t.id,
      url: t.url,
      title: t.title || t.url || 'Nouvel onglet',
      faviconUrl: t.faviconUrl,
      isActive: t.id === inst.activeTabId,
      isLoading: t.isLoading,
      canGoBack: t.canGoBack,
      canGoForward: t.canGoForward,
      errorMessage: t.errorMessage,
    }));
  }

  private broadcast(inst: UserBrowserInstance, payload: Record<string, unknown>): void {
    const serialized = JSON.stringify(payload);
    for (const client of inst.clients) {
      if (client.ws.readyState === 1) {
        client.ws.send(serialized);
      }
    }
  }

  private async persistTabsMetadata(inst: UserBrowserInstance, force = false): Promise<void> {
    if (inst.stopping && !force) return;
    const tabs = this.serializeTabs(inst);
    const paths = getUserStoragePaths(inst.userId, inst.profileId);
    await fs
      .writeFile(
        paths.tabsMetadataFile,
        JSON.stringify({ activeTabId: inst.activeTabId, tabs, updatedAt: new Date().toISOString() }, null, 2),
        { mode: 0o600 }
      )
      .catch(() => {});

    this.broadcast(inst, {
      type: 'tabs:update',
      tabs,
      activeTabId: inst.activeTabId,
      activeProfileId: inst.profileId,
    });

    if (this.hooks.onTabsChanged) {
      await this.hooks.onTabsChanged(inst.userId, tabs).catch(() => {});
    }
  }

  private async readSavedTabsMetadata(
    userId: string,
    profileId = 'default'
  ): Promise<Array<{ id?: string; url: string; isActive?: boolean }>> {
    const paths = getUserStoragePaths(userId, profileId);
    try {
      const raw = await fs.readFile(paths.tabsMetadataFile, 'utf8');
      const parsed = JSON.parse(raw) as { tabs?: Array<{ id?: string; url: string; isActive?: boolean }> };
      if (Array.isArray(parsed.tabs) && parsed.tabs.length > 0) {
        return parsed.tabs;
      }
    } catch {
      // Pas de métadonnées locales encore enregistrées
    }
    return [];
  }

  public async ensureStarted(
    userId: string,
    options: {
      profileId?: string;
      homepageUrl?: string;
      initialTabs?: Array<{ id?: string; url: string; isActive?: boolean }>;
      maxDownloadSizeMb?: number;
      controllerDeviceId?: string | null;
    } = {}
  ): Promise<UserBrowserInstance> {
    const existing = this.instances.get(userId);
    if (existing && !existing.stopping) {
      if (options.maxDownloadSizeMb) {
        existing.maxDownloadSizeBytes = options.maxDownloadSizeMb * 1024 * 1024;
      }
      if (!existing.controllerDeviceId && options.controllerDeviceId) {
        existing.controllerDeviceId = options.controllerDeviceId;
      }
      return existing;
    }

    const inFlight = this.launching.get(userId);
    if (inFlight) {
      return inFlight;
    }

    const launchPromise = this.launchForUser(userId, options).finally(() => {
      this.launching.delete(userId);
    });
    this.launching.set(userId, launchPromise);
    return launchPromise;
  }

  private async launchForUser(
    userId: string,
    options: {
      profileId?: string;
      homepageUrl?: string;
      initialTabs?: Array<{ id?: string; url: string; isActive?: boolean }>;
      maxDownloadSizeMb?: number;
      controllerDeviceId?: string | null;
    }
  ): Promise<UserBrowserInstance> {
    const registry = await loadChromeProfilesRegistry(userId);
    const requestedProfileId = options.profileId
      ? sanitizeProfileId(options.profileId)
      : registry.activeProfileId;
    const profileId = registry.profiles.some((p) => p.id === requestedProfileId)
      ? requestedProfileId
      : 'default';

    const paths = await ensureUserStorageDirectories(userId, profileId);

    // Vérification stricte du verrou de processus pour empêcher deux Chrome d'écrire dans le même profil
    if (fsSync.existsSync(paths.lockFile)) {
      try {
        const lockContent = await fs.readFile(paths.lockFile, 'utf8');
        const lockJson = JSON.parse(lockContent) as { pid?: number };
        if (lockJson.pid && lockJson.pid !== process.pid && isProcessAlive(lockJson.pid)) {
          throw new Error(
            'Une autre instance Chrome utilise déjà ce profil utilisateur.'
          );
        }
      } catch (err) {
        if (err instanceof Error && err.message.includes('autre instance')) {
          throw err;
        }
      }
    }

    await cleanStaleChromiumLocks(userId, profileId);
    await fs.writeFile(
      paths.lockFile,
      JSON.stringify({ pid: process.pid, userId, profileId, startedAt: new Date().toISOString() }),
      { mode: 0o600 }
    );

    const chromium = await loadPlaywrightChromium();
    const { executablePath, isHeadlessShell } = resolveChromiumBinary(chromium);
    const browserIdentity = resolveDesktopBrowserIdentity(executablePath);
    const userAgent = browserIdentity.userAgent;
    const viewport = { width: 1280, height: 800 };
    const hasX11Display = Boolean(process.env.DISPLAY?.trim());
    const launchArgs = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      '--lang=fr-FR,fr',
      '--window-size=1280,800',
      '--no-first-run',
      '--no-default-browser-check',
      `--user-agent=${userAgent}`,
    ];
    if (!isHeadlessShell && !hasX11Display) {
      // Utilise le vrai moteur Chrome complet avec --headless=new au lieu de headless-shell
      launchArgs.unshift('--headless=new');
    }

    const context = await chromium.launchPersistentContext(paths.chromiumProfile, {
      executablePath,
      headless: isHeadlessShell,
      javaScriptEnabled: true,
      serviceWorkers: 'allow',
      permissions: ['clipboard-read', 'clipboard-write'],
      acceptDownloads: true,
      downloadsPath: paths.downloads,
      viewport,
      userAgent,
      locale: 'fr-FR',
      timezoneId: 'Europe/Paris',
      colorScheme: 'light',
      deviceScaleFactor: 1,
      hasTouch: false,
      ignoreHTTPSErrors: false,
      ignoreDefaultArgs: ['--enable-automation'],
      args: launchArgs,
    });

    // Harmonise les propriétés navigateur standards d'un poste desktop Chrome (JS pur sans transpilation)
    await context.addInitScript({
      content: `
        (function () {
          var navProto = Object.getPrototypeOf(navigator);
          try {
            Object.defineProperty(navProto, 'languages', {
              get: function () { return ['fr-FR', 'fr', 'en-US', 'en']; },
              configurable: true
            });
          } catch (e) {}

          try {
            if (!navigator.plugins || navigator.plugins.length === 0) {
              var makeMime = function (type, suffixes, desc) {
                var m = Object.create(MimeType.prototype);
                Object.defineProperties(m, {
                  type: { value: type, enumerable: true },
                  suffixes: { value: suffixes, enumerable: true },
                  description: { value: desc, enumerable: true }
                });
                return m;
              };
              var pdfMime = makeMime('application/pdf', 'pdf', 'Portable Document Format');
              var makePlugin = function (name, filename, desc) {
                var p = Object.create(Plugin.prototype);
                Object.defineProperties(p, {
                  name: { value: name, enumerable: true },
                  filename: { value: filename, enumerable: true },
                  description: { value: desc, enumerable: true },
                  length: { value: 1, enumerable: true },
                  0: { value: pdfMime, enumerable: true }
                });
                p.item = function (i) { return this[i] || null; };
                p.namedItem = function (k) { return k === 'application/pdf' ? pdfMime : null; };
                return p;
              };
              var pList = [
                makePlugin('PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format'),
                makePlugin('Chrome PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format'),
                makePlugin('Chromium PDF Viewer', 'internal-pdf-viewer', 'Portable Document Format')
              ];
              var pluginArray = Object.create(PluginArray.prototype);
              pList.forEach(function (pl, idx) {
                Object.defineProperty(pluginArray, idx, { value: pl, enumerable: true });
                Object.defineProperty(pluginArray, pl.name, { value: pl, enumerable: false });
              });
              Object.defineProperty(pluginArray, 'length', { value: pList.length, enumerable: true });
              pluginArray.item = function (i) { return pList[i] || null; };
              pluginArray.namedItem = function (n) { return pList.find(function (x) { return x.name === n; }) || null; };
              pluginArray.refresh = function () {};
              Object.defineProperty(navProto, 'plugins', {
                get: function () { return pluginArray; },
                configurable: true
              });

              var mimeArray = Object.create(MimeTypeArray.prototype);
              Object.defineProperty(mimeArray, 0, { value: pdfMime, enumerable: true });
              Object.defineProperty(mimeArray, 'application/pdf', { value: pdfMime, enumerable: false });
              Object.defineProperty(mimeArray, 'length', { value: 1, enumerable: true });
              mimeArray.item = function (i) { return i === 0 ? pdfMime : null; };
              mimeArray.namedItem = function (n) { return n === 'application/pdf' ? pdfMime : null; };
              Object.defineProperty(navProto, 'mimeTypes', {
                get: function () { return mimeArray; },
                configurable: true
              });
            }
          } catch (e) {}

          try {
            if (!navigator.hardwareConcurrency || navigator.hardwareConcurrency < 4) {
              Object.defineProperty(navProto, 'hardwareConcurrency', {
                get: function () { return 8; },
                configurable: true
              });
            }
          } catch (e) {}

          try {
            if (typeof Notification !== 'undefined' && Notification.permission === 'denied') {
              Object.defineProperty(Notification, 'permission', {
                get: function () { return 'default'; },
                configurable: true
              });
            }
          } catch (e) {}

          try {
            if (!window.chrome) {
              window.chrome = {
                runtime: {},
                app: { isInstalled: false, InstallState: { DISABLED: 'disabled', INSTALLED: 'installed', NOT_INSTALLED: 'not_installed' } },
                csi: function () { return {}; },
                loadTimes: function () { return {}; }
              };
            }
          } catch (e) {}

          try {
            if (navigator.permissions && navigator.permissions.query) {
              var origQuery = navigator.permissions.query.bind(navigator.permissions);
              navigator.permissions.query = function (parameters) {
                if (parameters && parameters.name === 'notifications') {
                  return Promise.resolve({
                    state: 'prompt',
                    onchange: null
                  });
                }
                return origQuery(parameters);
              };
            }
          } catch (e) {}

          try {
            var patchWebGL = function (proto) {
              if (!proto || !proto.getParameter) return;
              var origGetParam = proto.getParameter;
              proto.getParameter = function (param) {
                var val = origGetParam.call(this, param);
                if (param === 37445 && typeof val === 'string' && /Google/i.test(val)) {
                  return 'Intel Inc.';
                }
                if (param === 37446 && typeof val === 'string' && /SwiftShader/i.test(val)) {
                  return 'ANGLE (Intel, Mesa Intel(R) UHD Graphics 630 (CFL GT2), OpenGL 4.6)';
                }
                return val;
              };
            };
            if (typeof WebGLRenderingContext !== 'undefined') patchWebGL(WebGLRenderingContext.prototype);
            if (typeof WebGL2RenderingContext !== 'undefined') patchWebGL(WebGL2RenderingContext.prototype);
          } catch (e) {}
        })();
      `,
    });

    // Protection réseau SSRF à l'intérieur du contexte Chromium + nettoyage Sec-CH-UA résiduel
    await context.route('**/*', async (route) => {
      try {
        const reqUrl = route.request().url();
        if (reqUrl.startsWith('data:') || reqUrl.startsWith('blob:') || reqUrl === 'about:blank') {
          await route.continue().catch(() => {});
          return;
        }
        const check = await validatePublicNavigationUrl(reqUrl, { skipDnsLookup: false });
        if (!check.allowed) {
          await route.abort('blockedbyclient').catch(() => {});
          return;
        }
        const headers = route.request().headers();
        if (headers['sec-ch-ua'] && /HeadlessChrome/i.test(headers['sec-ch-ua'])) {
          await route
            .continue({
              headers: {
                ...headers,
                'sec-ch-ua': browserIdentity.secChUa,
              },
            })
            .catch(() => {});
          return;
        }
        await route.continue().catch(() => {});
      } catch {
        // Ignore les routes interrompues pendant une navigation ou fermeture d'onglet
      }
    });

    const inst: UserBrowserInstance = {
      userId,
      profileId,
      context,
      tabs: new Map(),
      activeTabId: null,
      cdpSession: null,
      screencastActive: false,
      clients: new Set(),
      controllerDeviceId: options.controllerDeviceId ?? null,
      viewport,
      maxDownloadSizeBytes: (options.maxDownloadSizeMb ?? 250) * 1024 * 1024,
      lastActivityAt: Date.now(),
      stopping: false,
      internalNewPageDepth: 0,
    };

    this.instances.set(userId, inst);

    context.on('page', (newPage) => {
      if (inst.internalNewPageDepth > 0) return;
      // Capture les popups target=_blank et OAuth comme de vrais onglets persistants
      const alreadyTracked = Array.from(inst.tabs.values()).some((t) => t.page === newPage);
      if (!alreadyTracked) {
        const tabId = crypto.randomUUID();
        const managed = this.attachPageListeners(inst, tabId, newPage);
        void this.applyPageIdentity(inst, managed);
        inst.activeTabId = tabId;
        void this.attachScreencastToActiveTab(inst);
        void this.persistTabsMetadata(inst);
      }
    });

    context.on('close', () => {
      if (!inst.stopping) {
        this.instances.delete(userId);
        void fs.rm(paths.lockFile, { force: true }).catch(() => {});
        if (this.hooks.onStatusChanged) {
          void this.hooks.onStatusChanged(userId, 'stopped', null).catch(() => {});
        }
      }
    });

    const savedLocalTabs = await this.readSavedTabsMetadata(userId, profileId);
    const tabsToRestore =
      savedLocalTabs.length > 0
        ? savedLocalTabs
        : profileId === 'default' && options.initialTabs && options.initialTabs.length > 0
          ? options.initialTabs
          : [];

    const existingPages = context.pages();
    let firstPage = existingPages[0];
    if (!firstPage) {
      inst.internalNewPageDepth++;
      try {
        firstPage = await context.newPage();
      } finally {
        inst.internalNewPageDepth--;
      }
    }

    if (tabsToRestore.length > 0) {
      let chosenActiveId: string | null = null;
      for (let i = 0; i < tabsToRestore.length; i++) {
        const spec = tabsToRestore[i];
        let page = firstPage;
        if (i > 0) {
          inst.internalNewPageDepth++;
          try {
            page = await context.newPage();
          } finally {
            inst.internalNewPageDepth--;
          }
        }
        const tabId = spec.id || crypto.randomUUID();
        const managed = this.attachPageListeners(inst, tabId, page);
        await this.applyPageIdentity(inst, managed);
        if (spec.isActive || i === 0) {
          chosenActiveId = tabId;
        }
        const safeCheck = await validatePublicNavigationUrl(spec.url);
        if (safeCheck.allowed && safeCheck.normalizedUrl && safeCheck.normalizedUrl !== 'about:blank') {
          void page.goto(safeCheck.normalizedUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
        }
      }
      inst.activeTabId = chosenActiveId;
    } else {
      const tabId = crypto.randomUUID();
      const managed = this.attachPageListeners(inst, tabId, firstPage);
      await this.applyPageIdentity(inst, managed);
      inst.activeTabId = tabId;
      const startUrl = options.homepageUrl || 'https://www.google.com';
      const safeCheck = await validatePublicNavigationUrl(startUrl);
      if (safeCheck.allowed && safeCheck.normalizedUrl) {
        await firstPage.goto(safeCheck.normalizedUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      }
    }

    await this.attachScreencastToActiveTab(inst);
    await this.persistTabsMetadata(inst);

    if (this.hooks.onStatusChanged) {
      await this.hooks.onStatusChanged(userId, 'running', inst.controllerDeviceId).catch(() => {});
    }

    return inst;
  }

  private async applyPageIdentity(inst: UserBrowserInstance, managed: ManagedTab): Promise<void> {
    if (managed.cdpUaSession || managed.page.isClosed()) return;
    try {
      const session = await inst.context.newCDPSession(managed.page);
      managed.cdpUaSession = session;
      const id = resolveDesktopBrowserIdentity(resolveChromiumExecutablePath());
      await session
        .send('Emulation.setUserAgentOverride', {
          userAgent: id.userAgent,
          acceptLanguage: 'fr-FR,fr,en-US,en',
          platform: 'Linux x86_64',
          userAgentMetadata: {
            brands: [
              { brand: 'Google Chrome', version: id.majorVersion },
              { brand: 'Chromium', version: id.majorVersion },
              { brand: 'Not(A:Brand', version: '24' },
            ],
            fullVersionList: [
              { brand: 'Google Chrome', version: id.fullVersion },
              { brand: 'Chromium', version: id.fullVersion },
              { brand: 'Not(A:Brand', version: '24.0.0.0' },
            ],
            platform: 'Linux',
            platformVersion: '6.6.0',
            architecture: 'x86',
            model: '',
            mobile: false,
          },
        })
        .catch(() => {});
    } catch {
      // Ignore si la page se ferme immédiatement
    }
  }

  private attachPageListeners(inst: UserBrowserInstance, tabId: string, page: Page): ManagedTab {
    const managed: ManagedTab = {
      id: tabId,
      page,
      url: page.url() || 'about:blank',
      title: 'Nouvel onglet',
      faviconUrl: faviconForUrl(page.url()),
      isLoading: false,
      canGoBack: false,
      canGoForward: false,
      errorMessage: null,
      lastRecordedUrl: '',
      cdpUaSession: null,
    };
    inst.tabs.set(tabId, managed);

    const refreshMeta = async () => {
      try {
        if (page.isClosed()) return;
        const currentUrl = page.url();
        const currentTitle = (await page.title().catch(() => '')) || currentUrl || 'Nouvel onglet';
        managed.url = currentUrl;
        managed.title = currentTitle;
        managed.faviconUrl = faviconForUrl(currentUrl);
        await this.persistTabsMetadata(inst);
      } catch {
        // Page fermée entre-temps
      }
    };

    page.on('framenavigated', async (frame) => {
      if (frame !== page.mainFrame()) return;
      inst.lastActivityAt = Date.now();
      const newUrl = frame.url();
      managed.url = newUrl;
      managed.faviconUrl = faviconForUrl(newUrl);
      managed.errorMessage = null;
      await refreshMeta();

      if (
        newUrl &&
        newUrl !== 'about:blank' &&
        (newUrl.startsWith('http://') || newUrl.startsWith('https://')) &&
        newUrl !== managed.lastRecordedUrl
      ) {
        managed.lastRecordedUrl = newUrl;
        if (this.hooks.onHistoryVisit) {
          void this.hooks
            .onHistoryVisit(inst.userId, {
              url: newUrl,
              title: managed.title || newUrl,
              faviconUrl: managed.faviconUrl,
            })
            .catch(() => {});
        }
      }
    });

    page.on('load', async () => {
      managed.isLoading = false;
      await refreshMeta();
    });

    page.on('domcontentloaded', async () => {
      managed.isLoading = false;
      await refreshMeta();
    });

    page.on('download', async (download) => {
      const downloadId = crypto.randomUUID();
      const fileName = sanitizeDownloadFilename(download.suggestedFilename());
      const uniqueFileName = `${Date.now()}-${fileName}`;
      const targetPath = resolveInsideUserDir(inst.userId, 'downloads', uniqueFileName);
      const relativePath = path.join('downloads', uniqueFileName);
      const sourceUrl = download.url();

      if (this.hooks.onDownloadEvent) {
        void this.hooks
          .onDownloadEvent(inst.userId, {
            id: downloadId,
            fileName,
            relativePath,
            sourceUrl,
            mimeType: 'application/octet-stream',
            sizeBytes: 0,
            receivedBytes: 0,
            status: 'in_progress',
          })
          .catch(() => {});
      }

      this.broadcast(inst, {
        type: 'download:started',
        download: { id: downloadId, fileName, status: 'in_progress' },
      });

      try {
        await download.saveAs(targetPath);
        const stat = await fs.stat(targetPath);
        if (stat.size > inst.maxDownloadSizeBytes) {
          await fs.rm(targetPath, { force: true });
          throw new Error(
            `Le fichier dépasse la limite autorisée (${Math.round(inst.maxDownloadSizeBytes / 1024 / 1024)} Mo).`
          );
        }

        if (this.hooks.onDownloadEvent) {
          void this.hooks
            .onDownloadEvent(inst.userId, {
              id: downloadId,
              fileName,
              relativePath,
              sourceUrl,
              mimeType: 'application/octet-stream',
              sizeBytes: stat.size,
              receivedBytes: stat.size,
              status: 'completed',
            })
            .catch(() => {});
        }

        this.broadcast(inst, {
          type: 'download:completed',
          download: { id: downloadId, fileName, sizeBytes: stat.size, status: 'completed' },
        });
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Échec du téléchargement.';
        if (this.hooks.onDownloadEvent) {
          void this.hooks
            .onDownloadEvent(inst.userId, {
              id: downloadId,
              fileName,
              relativePath,
              sourceUrl,
              mimeType: 'application/octet-stream',
              sizeBytes: 0,
              receivedBytes: 0,
              status: 'failed',
            })
            .catch(() => {});
        }
        this.broadcast(inst, {
          type: 'download:failed',
          download: { id: downloadId, fileName, error: message, status: 'failed' },
        });
      }
    });

    page.on('close', () => {
      if (managed.cdpUaSession) {
        void managed.cdpUaSession.detach().catch(() => {});
        managed.cdpUaSession = null;
      }
      if (inst.stopping) return;
      inst.tabs.delete(tabId);
      if (inst.activeTabId === tabId) {
        const nextTab = Array.from(inst.tabs.values())[0];
        inst.activeTabId = nextTab ? nextTab.id : null;
        if (inst.activeTabId) {
          void this.attachScreencastToActiveTab(inst);
        }
      }
      void this.persistTabsMetadata(inst);
    });

    return managed;
  }

  private async attachScreencastToActiveTab(inst: UserBrowserInstance): Promise<void> {
    if (inst.cdpSession) {
      try {
        await inst.cdpSession.send('Page.stopScreencast').catch(() => {});
        await inst.cdpSession.detach().catch(() => {});
      } catch {
        // Ignore
      }
      inst.cdpSession = null;
      inst.screencastActive = false;
    }

    if (!inst.activeTabId) return;
    const activeTab = inst.tabs.get(inst.activeTabId);
    if (!activeTab || activeTab.page.isClosed()) return;

    try {
      await activeTab.page.bringToFront().catch(() => {});
      await activeTab.page.setViewportSize(inst.viewport).catch(() => {});
      const cdp = await inst.context.newCDPSession(activeTab.page);
      inst.cdpSession = cdp;

      cdp.on('Page.screencastFrame', async (event) => {
        try {
          await cdp.send('Page.screencastFrameAck', { sessionId: event.sessionId });
        } catch {
          // Session fermée
        }
        if (inst.clients.size > 0) {
          const msg = JSON.stringify({
            type: 'frame',
            data: event.data,
            metadata: event.metadata,
            tabId: inst.activeTabId,
          });
          for (const client of inst.clients) {
            if (client.ws.readyState === 1) {
              client.ws.send(msg);
            }
          }
        }
      });

      if (inst.clients.size > 0) {
        await cdp.send('Page.startScreencast', {
          format: 'jpeg',
          quality: 78,
          maxWidth: inst.viewport.width,
          maxHeight: inst.viewport.height,
          everyNthFrame: 1,
        });
        inst.screencastActive = true;
      }
    } catch {
      // Ignore si l'onglet est en cours de fermeture
    }
  }

  public async registerWebSocketClient(
    userId: string,
    conn: BrowserClientConnection
  ): Promise<void> {
    const inst = await this.ensureStarted(userId, {
      controllerDeviceId: conn.deviceId,
    });

    // Supprimer d'éventuelles anciennes connexions du même deviceId
    for (const existing of inst.clients) {
      if (existing.deviceId === conn.deviceId && existing.ws !== conn.ws) {
        inst.clients.delete(existing);
      }
    }

    inst.clients.add(conn);
    if (!inst.controllerDeviceId) {
      inst.controllerDeviceId = conn.deviceId;
    }

    if (inst.cdpSession && !inst.screencastActive) {
      await inst.cdpSession
        .send('Page.startScreencast', {
          format: 'jpeg',
          quality: 78,
          maxWidth: inst.viewport.width,
          maxHeight: inst.viewport.height,
          everyNthFrame: 1,
        })
        .then(() => {
          inst.screencastActive = true;
        })
        .catch(() => {});
    }

    // Envoyer l'état initial complet + capture instantanée
    if (conn.ws.readyState === 1) {
      conn.ws.send(
        JSON.stringify({
          type: 'session:init',
          ...this.getStatus(userId),
        })
      );
    }

    // Capturer immédiatement un frame pour ne pas attendre un changement visuel
    const activeTab = inst.activeTabId ? inst.tabs.get(inst.activeTabId) : null;
    if (activeTab && !activeTab.page.isClosed()) {
      const buf = await activeTab.page.screenshot({ type: 'jpeg', quality: 78 }).catch(() => null);
      if (buf && conn.ws.readyState === 1) {
        conn.ws.send(
          JSON.stringify({
            type: 'frame',
            data: buf.toString('base64'),
            metadata: {
              deviceWidth: inst.viewport.width,
              deviceHeight: inst.viewport.height,
            },
            tabId: inst.activeTabId,
          })
        );
      }
    }

    this.broadcastControlState(inst);
  }

  public unregisterWebSocketClient(userId: string, ws: WebSocket): void {
    const inst = this.instances.get(userId);
    if (!inst) return;
    for (const client of inst.clients) {
      if (client.ws === ws) {
        inst.clients.delete(client);
      }
    }
    if (inst.clients.size === 0 && inst.cdpSession && inst.screencastActive) {
      void inst.cdpSession.send('Page.stopScreencast').catch(() => {});
      inst.screencastActive = false;
    }
    this.broadcastControlState(inst);
  }

  private broadcastControlState(inst: UserBrowserInstance): void {
    this.broadcast(inst, {
      type: 'control:changed',
      controllerDeviceId: inst.controllerDeviceId,
      connectedDevices: Array.from(inst.clients).map((c) => ({
        deviceId: c.deviceId,
        deviceName: c.deviceName,
        deviceType: c.deviceType,
      })),
    });
  }

  public async claimControl(userId: string, deviceId: string): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst) return;
    inst.controllerDeviceId = deviceId;
    inst.lastActivityAt = Date.now();
    this.broadcastControlState(inst);
    if (this.hooks.onStatusChanged) {
      await this.hooks.onStatusChanged(userId, 'running', deviceId).catch(() => {});
    }
  }

  public isController(userId: string, deviceId: string): boolean {
    const inst = this.instances.get(userId);
    if (!inst) return false;
    return !inst.controllerDeviceId || inst.controllerDeviceId === deviceId;
  }

  public async resizeViewport(userId: string, width: number, height: number): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst) return;
    const w = Math.max(360, Math.min(1920, Math.round(width)));
    const h = Math.max(480, Math.min(1200, Math.round(height)));
    inst.viewport = { width: w, height: h };
    const activeTab = inst.activeTabId ? inst.tabs.get(inst.activeTabId) : null;
    if (activeTab && !activeTab.page.isClosed()) {
      await activeTab.page.setViewportSize(inst.viewport).catch(() => {});
      if (inst.cdpSession && inst.screencastActive) {
        await inst.cdpSession.send('Page.stopScreencast').catch(() => {});
        await inst.cdpSession
          .send('Page.startScreencast', {
            format: 'jpeg',
            quality: 78,
            maxWidth: w,
            maxHeight: h,
            everyNthFrame: 1,
          })
          .catch(() => {});
      }
    }
  }

  public async dispatchInput(
    userId: string,
    deviceId: string,
    input:
      | { kind: 'mouse'; type: 'mousePressed' | 'mouseReleased' | 'mouseMoved'; x: number; y: number; button?: 'left' | 'right' | 'middle'; clickCount?: number }
      | { kind: 'wheel'; x: number; y: number; deltaX: number; deltaY: number }
      | { kind: 'key'; type: 'keyDown' | 'keyUp'; key: string; code: string; text?: string; windowsVirtualKeyCode?: number; modifiers?: number }
      | { kind: 'insertText'; text: string }
  ): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst || !inst.cdpSession) return;
    if (!this.isController(userId, deviceId)) return;

    inst.lastActivityAt = Date.now();
    try {
      if (input.kind === 'mouse') {
        await inst.cdpSession.send('Input.dispatchMouseEvent', {
          type: input.type,
          x: input.x,
          y: input.y,
          button: input.button ?? 'left',
          clickCount: input.clickCount ?? 1,
        });
      } else if (input.kind === 'wheel') {
        await inst.cdpSession.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: input.x,
          y: input.y,
          deltaX: input.deltaX,
          deltaY: input.deltaY,
        });
      } else if (input.kind === 'key') {
        await inst.cdpSession.send('Input.dispatchKeyEvent', {
          type: input.type,
          key: input.key,
          code: input.code,
          text: input.text,
          windowsVirtualKeyCode: input.windowsVirtualKeyCode,
          modifiers: input.modifiers ?? 0,
        });
      } else if (input.kind === 'insertText') {
        await inst.cdpSession.send('Input.insertText', { text: input.text });
      }
    } catch {
      // Ignore transient CDP errors when page navigates
    }
  }

  public async navigate(userId: string, rawUrl: string, tabId?: string): Promise<{ ok: boolean; error?: string; url?: string }> {
    const validation = await validatePublicNavigationUrl(rawUrl);
    if (!validation.allowed || !validation.normalizedUrl) {
      return { ok: false, error: validation.reason || 'URL bloquée pour des raisons de sécurité.' };
    }

    const inst = await this.ensureStarted(userId);
    const targetId = tabId || inst.activeTabId;
    const target = targetId ? inst.tabs.get(targetId) : Array.from(inst.tabs.values())[0];
    if (!target) {
      return { ok: false, error: 'Aucun onglet actif.' };
    }

    target.isLoading = true;
    target.errorMessage = null;
    await this.persistTabsMetadata(inst);

    try {
      await target.page.goto(validation.normalizedUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 25000,
      });
      target.isLoading = false;
      target.canGoBack = true;
      await this.persistTabsMetadata(inst);
      return { ok: true, url: target.page.url() };
    } catch (err) {
      target.isLoading = false;
      const msg = err instanceof Error ? err.message : 'Erreur de chargement de la page.';
      target.errorMessage = msg;
      await this.persistTabsMetadata(inst);
      return { ok: false, error: msg };
    }
  }

  public async createTab(userId: string, initialUrl = 'https://www.google.com'): Promise<PersistedTabState> {
    const inst = await this.ensureStarted(userId);
    let page: Page;
    inst.internalNewPageDepth++;
    try {
      page = await inst.context.newPage();
    } finally {
      inst.internalNewPageDepth--;
    }
    const tabId = crypto.randomUUID();
    const managed = this.attachPageListeners(inst, tabId, page);
    await this.applyPageIdentity(inst, managed);
    inst.activeTabId = tabId;
    await this.attachScreencastToActiveTab(inst);

    const check = await validatePublicNavigationUrl(initialUrl);
    if (check.allowed && check.normalizedUrl && check.normalizedUrl !== 'about:blank') {
      void page.goto(check.normalizedUrl, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    }

    await this.persistTabsMetadata(inst);
    return this.serializeTabs(inst).find((t) => t.id === tabId)!;
  }

  public async activateTab(userId: string, tabId: string): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst || !inst.tabs.has(tabId)) return;
    inst.activeTabId = tabId;
    await this.attachScreencastToActiveTab(inst);
    await this.persistTabsMetadata(inst);
  }

  public async closeTab(userId: string, tabId: string): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst) return;
    const target = inst.tabs.get(tabId);
    if (!target) return;

    if (inst.tabs.size <= 1) {
      // Garde toujours au moins un onglet ouvert en réinitialisant vers Google
      await this.navigate(userId, 'https://www.google.com', tabId);
      return;
    }

    await target.page.close().catch(() => {});
    inst.tabs.delete(tabId);
    if (inst.activeTabId === tabId) {
      const next = Array.from(inst.tabs.values())[0];
      inst.activeTabId = next ? next.id : null;
      await this.attachScreencastToActiveTab(inst);
    }
    await this.persistTabsMetadata(inst);
  }

  public async goBack(userId: string): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst || !inst.activeTabId) return;
    const tab = inst.tabs.get(inst.activeTabId);
    if (!tab) return;
    await tab.page.goBack({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await this.persistTabsMetadata(inst);
  }

  public async goForward(userId: string): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst || !inst.activeTabId) return;
    const tab = inst.tabs.get(inst.activeTabId);
    if (!tab) return;
    await tab.page.goForward({ waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
    await this.persistTabsMetadata(inst);
  }

  public async reload(userId: string): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst || !inst.activeTabId) return;
    const tab = inst.tabs.get(inst.activeTabId);
    if (!tab) return;
    tab.isLoading = true;
    await this.persistTabsMetadata(inst);
    await tab.page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    tab.isLoading = false;
    await this.persistTabsMetadata(inst);
  }

  public async clearCookies(userId: string, profileId?: string): Promise<void> {
    const inst = this.instances.get(userId);
    const targetProfileId = profileId ? sanitizeProfileId(profileId) : inst?.profileId || 'default';
    if (inst && inst.profileId === targetProfileId) {
      await inst.context.clearCookies();
    } else {
      const paths = getUserStoragePaths(userId, targetProfileId);
      const cookiesPath = path.join(paths.chromiumProfile, 'Default', 'Cookies');
      await fs.rm(cookiesPath, { force: true }).catch(() => {});
    }
  }

  private async withProfileContext<T>(
    userId: string,
    profileId: string | undefined,
    fn: (context: BrowserContext) => Promise<T>
  ): Promise<T> {
    const registry = await loadChromeProfilesRegistry(userId);
    const targetProfileId = profileId ? sanitizeProfileId(profileId) : registry.activeProfileId;
    const inst = this.instances.get(userId);

    if (inst && !inst.stopping && inst.profileId === targetProfileId) {
      return fn(inst.context);
    }

    if (!inst) {
      const started = await this.ensureStarted(userId, { profileId: targetProfileId });
      return fn(started.context);
    }

    // Si un autre profil est actuellement actif, on ouvre brièvement le profil cible isolé
    const paths = await ensureUserStorageDirectories(userId, targetProfileId);
    await cleanStaleChromiumLocks(userId, targetProfileId);
    const chromium = await loadPlaywrightChromium();
    const { executablePath, isHeadlessShell } = resolveChromiumBinary(chromium);
    const browserIdentity = resolveDesktopBrowserIdentity(executablePath);
    const hasX11Display = Boolean(process.env.DISPLAY?.trim());
    const launchArgs = [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--disable-dev-shm-usage',
      '--disable-blink-features=AutomationControlled',
      `--user-agent=${browserIdentity.userAgent}`,
    ];
    if (!isHeadlessShell && !hasX11Display) {
      launchArgs.unshift('--headless=new');
    }

    const tempCtx = await chromium.launchPersistentContext(paths.chromiumProfile, {
      executablePath,
      headless: isHeadlessShell,
      ignoreDefaultArgs: ['--enable-automation'],
      args: launchArgs,
    });
    try {
      return await fn(tempCtx);
    } finally {
      await tempCtx.close().catch(() => {});
    }
  }

  private async normalizeManualCookies(
    rawInput: unknown
  ): Promise<
    Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      expires?: number;
      httpOnly: boolean;
      secure: boolean;
      sameSite: 'Strict' | 'Lax' | 'None';
    }>
  > {
    const list = Array.isArray(rawInput) ? rawInput : [rawInput];
    if (list.length === 0) {
      throw new Error('Aucun cookie à ajouter.');
    }
    if (list.length > 500) {
      throw new Error('Maximum 500 cookies par importation.');
    }

    const normalized: Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      expires?: number;
      httpOnly: boolean;
      secure: boolean;
      sameSite: 'Strict' | 'Lax' | 'None';
    }> = [];

    for (const item of list) {
      if (!item || typeof item !== 'object') {
        throw new Error('Format de cookie invalide.');
      }
      const c = item as Record<string, unknown>;
      const name = typeof c.name === 'string' ? c.name.trim() : '';
      const value = typeof c.value === 'string' ? c.value : String(c.value ?? '');
      if (!name || name.length > 256 || /[\r\n\0;]/.test(name)) {
        throw new Error(`Nom de cookie invalide : "${name || '(vide)'}".`);
      }
      if (value.length > 16384 || /[\r\n\0]/.test(value)) {
        throw new Error(`Valeur de cookie invalide pour "${name}".`);
      }

      let rawDomain = typeof c.domain === 'string' ? c.domain.trim() : '';
      const rawUrl = typeof c.url === 'string' ? c.url.trim() : '';
      if (!rawDomain && rawUrl) {
        try {
          rawDomain = new URL(rawUrl).hostname;
        } catch {
          throw new Error(`URL invalide pour le cookie "${name}".`);
        }
      } else if (/^https?:\/\//i.test(rawDomain)) {
        try {
          rawDomain = new URL(rawDomain).hostname;
        } catch {
          throw new Error(`Domaine invalide pour le cookie "${name}".`);
        }
      }

      const hostForValidation = rawDomain.replace(/^\.+/, '').toLowerCase();
      if (!hostForValidation) {
        throw new Error(`Le domaine est obligatoire pour le cookie "${name}".`);
      }

      const ssrfCheck = await validatePublicNavigationUrl(`https://${hostForValidation}`, {
        skipDnsLookup: true,
      });
      if (!ssrfCheck.allowed) {
        throw new Error(`Domaine refusé pour le cookie "${name}" (${hostForValidation}).`);
      }

      let cookiePath = typeof c.path === 'string' && c.path.trim() ? c.path.trim() : '/';
      if (!cookiePath.startsWith('/')) cookiePath = `/${cookiePath}`;

      const rawSameSite = typeof c.sameSite === 'string' ? c.sameSite.toLowerCase().trim() : 'lax';
      let sameSite: 'Strict' | 'Lax' | 'None' = 'Lax';
      if (rawSameSite === 'strict') sameSite = 'Strict';
      else if (rawSameSite === 'none' || rawSameSite === 'no_restriction') sameSite = 'None';
      else sameSite = 'Lax';

      let domain = rawDomain.toLowerCase();
      let secure = Boolean(c.secure);
      if (sameSite === 'None' || name.startsWith('__Secure-') || name.startsWith('__Host-')) {
        secure = true;
      }
      if (name.startsWith('__Host-')) {
        domain = hostForValidation;
        cookiePath = '/';
      }

      const httpOnly = Boolean(c.httpOnly);
      const rawExp = c.expires ?? c.expirationDate;
      let expires: number | undefined;
      if (typeof rawExp === 'number' && Number.isFinite(rawExp) && rawExp > 0) {
        expires = Math.floor(rawExp);
      }

      normalized.push({
        name,
        value,
        domain,
        path: cookiePath,
        ...(expires ? { expires } : {}),
        httpOnly,
        secure,
        sameSite,
      });
    }

    return normalized;
  }

  public async listCookies(userId: string, profileId?: string) {
    return this.withProfileContext(userId, profileId, async (context) => {
      const cookies = await context.cookies();
      return cookies
        .map((c) => ({
          name: c.name,
          value: c.value,
          domain: c.domain,
          path: c.path,
          expires: c.expires,
          httpOnly: c.httpOnly,
          secure: c.secure,
          sameSite: c.sameSite,
        }))
        .sort((a, b) => a.domain.localeCompare(b.domain) || a.name.localeCompare(b.name));
    });
  }

  public async addCookies(userId: string, profileId: string | undefined, rawCookies: unknown): Promise<number> {
    const normalized = await this.normalizeManualCookies(rawCookies);
    await this.withProfileContext(userId, profileId, async (context) => {
      await context.addCookies(normalized);
    });
    return normalized.length;
  }

  public async removeCookie(
    userId: string,
    profileId: string | undefined,
    target: { name: string; domain?: string; path?: string }
  ): Promise<void> {
    if (!target.name) {
      throw new Error('Nom du cookie manquant.');
    }
    await this.withProfileContext(userId, profileId, async (context) => {
      await context.clearCookies({
        name: target.name,
        domain: target.domain,
        path: target.path,
      });
    });
  }

  public async getConnectedServices(userId: string): Promise<
    Array<{
      id: string;
      label: string;
      domain: string;
      connected: boolean;
      url: string;
    }>
  > {
    const services = [
      {
        id: 'google',
        label: 'Google & Gmail',
        domain: 'google.com',
        url: 'https://mail.google.com',
        cookieNames: ['SID', 'HSID', 'SSID', 'SAPISID', '__Secure-1PSID'],
      },
      {
        id: 'outlook',
        label: 'Outlook / Microsoft',
        domain: 'live.com',
        url: 'https://outlook.live.com',
        cookieNames: ['MSPAuth', 'WLSSC', 'MSPOK', 'ESTSAUTH', 'ESTSAUTHPERSISTENT'],
      },
      {
        id: 'facebook',
        label: 'Facebook',
        domain: 'facebook.com',
        url: 'https://www.facebook.com',
        cookieNames: ['c_user', 'xs'],
      },
      {
        id: 'youtube',
        label: 'YouTube',
        domain: 'youtube.com',
        url: 'https://www.youtube.com',
        cookieNames: ['SID', 'SAPISID', '__Secure-1PSID', 'LOGIN_INFO'],
      },
      {
        id: 'github',
        label: 'GitHub',
        domain: 'github.com',
        url: 'https://github.com/login',
        cookieNames: ['user_session', 'logged_in'],
      },
      {
        id: 'linkedin',
        label: 'LinkedIn',
        domain: 'linkedin.com',
        url: 'https://www.linkedin.com',
        cookieNames: ['li_at'],
      },
    ];

    const inst = this.instances.get(userId);
    if (!inst || inst.stopping) {
      return services.map(({ id, label, domain, url }) => ({
        id,
        label,
        domain,
        connected: false,
        url,
      }));
    }

    const cookies = await inst.context.cookies().catch(() => []);
    return services.map(({ id, label, domain, url, cookieNames }) => {
      const connected = cookies.some(
        (c) =>
          c.domain.includes(domain) &&
          cookieNames.includes(c.name) &&
          (!c.expires || c.expires === -1 || c.expires * 1000 > Date.now())
      );
      return { id, label, domain, connected, url };
    });
  }

  public async switchProfile(
    userId: string,
    targetProfileId: string,
    options: { homepageUrl?: string; maxDownloadSizeMb?: number } = {}
  ): Promise<void> {
    const safeId = sanitizeProfileId(targetProfileId);
    await setActiveChromeSubProfile(userId, safeId);

    const existing = this.instances.get(userId);
    if (!existing) {
      return;
    }
    if (existing.profileId === safeId) {
      return;
    }

    const preservedClients = Array.from(existing.clients);
    const preservedController = existing.controllerDeviceId;
    const preservedViewport = { ...existing.viewport };

    // Ferme proprement l'ancien profil sans couper les WebSockets clients
    await this.stop(userId, { silentClients: true });

    const nextInst = await this.ensureStarted(userId, {
      profileId: safeId,
      homepageUrl: options.homepageUrl,
      maxDownloadSizeMb: options.maxDownloadSizeMb,
      controllerDeviceId: preservedController,
    });

    nextInst.viewport = preservedViewport;
    for (const client of preservedClients) {
      if (client.ws.readyState === 1) {
        nextInst.clients.add(client);
      }
    }

    await this.attachScreencastToActiveTab(nextInst);
    this.broadcast(nextInst, {
      type: 'session:init',
      ...this.getStatus(userId),
    });

    const activeTab = nextInst.activeTabId ? nextInst.tabs.get(nextInst.activeTabId) : null;
    if (activeTab && !activeTab.page.isClosed()) {
      const buf = await activeTab.page.screenshot({ type: 'jpeg', quality: 78 }).catch(() => null);
      if (buf) {
        this.broadcast(nextInst, {
          type: 'frame',
          data: buf.toString('base64'),
          metadata: {
            deviceWidth: nextInst.viewport.width,
            deviceHeight: nextInst.viewport.height,
          },
          tabId: nextInst.activeTabId,
        });
      }
    }
  }

  public async stop(userId: string, options: { silentClients?: boolean } = {}): Promise<void> {
    const inst = this.instances.get(userId);
    if (!inst) return;
    inst.stopping = true;
    await this.persistTabsMetadata(inst, true);

    if (inst.cdpSession) {
      await inst.cdpSession.send('Page.stopScreencast').catch(() => {});
      await inst.cdpSession.detach().catch(() => {});
      inst.cdpSession = null;
    }

    for (const tab of inst.tabs.values()) {
      if (tab.cdpUaSession) {
        await tab.cdpUaSession.detach().catch(() => {});
        tab.cdpUaSession = null;
      }
    }

    if (!options.silentClients) {
      for (const client of inst.clients) {
        if (client.ws.readyState === 1) {
          client.ws.send(JSON.stringify({ type: 'session:stopped' }));
        }
      }
    }

    await inst.context.close().catch(() => {});
    this.instances.delete(userId);

    const paths = getUserStoragePaths(userId, inst.profileId);
    await fs.rm(paths.lockFile, { force: true }).catch(() => {});

    if (this.hooks.onStatusChanged && !options.silentClients) {
      await this.hooks.onStatusChanged(userId, 'stopped', null).catch(() => {});
    }
  }

  public async stopAll(): Promise<void> {
    const userIds = Array.from(this.instances.keys());
    await Promise.all(userIds.map((uid) => this.stop(uid)));
  }
}

export const browserManager = new BrowserManager();
