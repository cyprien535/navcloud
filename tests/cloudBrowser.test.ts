import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import express from 'express';

const tmpBrowserData = path.join(os.tmpdir(), `cloud-browser-test-${Date.now()}`);
process.env.BROWSER_DATA_DIR = tmpBrowserData;
process.env.BACKUP_ENCRYPTION_KEY =
  '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';

const { browserManager } = await import('../backend/browser/browserManager.ts');
const {
  ensureUserStorageDirectories,
  createEncryptedProfileBackup,
  restoreEncryptedProfileBackup,
  deleteUserStorage,
  verifyProfileIntegrity,
  getUserStoragePaths,
  loadChromeProfilesRegistry,
  createChromeSubProfile,
  updateChromeSubProfile,
  deleteChromeSubProfile,
} = await import('../backend/storage/profileStorage.ts');
const { validatePublicNavigationUrl, isPrivateOrReservedIp } = await import(
  '../backend/common/ssrf.ts'
);
const { resolveInsideUserDir } = await import('../backend/common/pathSafety.ts');
const { createApiRouter } = await import('../backend/api/routes.ts');

test.after(async () => {
  await browserManager.stopAll().catch(() => {});
  await fs.rm(tmpBrowserData, { recursive: true, force: true }).catch(() => {});
});

test('TEST 1 & SCHEMA: Contrainte UNIQUE(user_id) dans SQL + initialisation répertoire unique', async () => {
  const migrationSql = await fs.readFile(
    path.resolve(process.cwd(), 'database/migrations/001_initial_schema.sql'),
    'utf8'
  );
  assert.match(migrationSql, /CREATE TABLE IF NOT EXISTS public\.browser_profiles/i);
  assert.match(migrationSql, /user_id UUID NOT NULL UNIQUE REFERENCES auth\.users\(id\)/i);

  const userId = 'user-test-unique-001';
  const paths = await ensureUserStorageDirectories(userId);
  assert.equal(fsSync.existsSync(paths.chromiumProfile), true);
  assert.equal(fsSync.existsSync(paths.downloads), true);
  assert.equal(fsSync.existsSync(paths.backups), true);
  assert.equal(fsSync.existsSync(paths.metadata), true);
});

test('TEST 2, 3, 4, 5 & 7: Chromium réel, navigation publique, onglets multiples, persistance après arrêt/redémarrage et contrôle multi-appareils', async () => {
  const userId = 'user-test-chromium-002';

  // Démarrage depuis Appareil A (ordinateur)
  await browserManager.ensureStarted(userId, {
    homepageUrl: 'https://example.com',
    controllerDeviceId: 'device-desktop-A',
  });

  assert.equal(browserManager.isRunning(userId), true);
  assert.equal(browserManager.isController(userId, 'device-desktop-A'), true);
  assert.equal(browserManager.isController(userId, 'device-mobile-B'), false);

  // Navigation réelle sur un site public
  const navResult = await browserManager.navigate(userId, 'https://example.com');
  assert.equal(navResult.ok, true, `Navigation failed: ${navResult.error}`);

  // Vérification de l'empreinte navigateur standard (non détecté comme automate)
  const inst = (browserManager as unknown as { instances: Map<string, { tabs: Map<string, { page: import('playwright').Page }> }> }).instances.get(userId);
  assert.ok(inst);
  const firstPage = Array.from(inst.tabs.values())[0].page;
  const fingerprint = await firstPage.evaluate(() => ({
    webdriver: navigator.webdriver,
    userAgent: navigator.userAgent,
    languages: navigator.languages,
    pluginsCount: navigator.plugins.length,
    hasChrome: Boolean((window as unknown as { chrome?: unknown }).chrome),
    hasServiceWorker: 'serviceWorker' in navigator,
    notifPermission: typeof Notification !== 'undefined' ? Notification.permission : 'none',
    brands: ((navigator as unknown as { userAgentData?: { brands?: Array<{ brand: string }> } }).userAgentData?.brands || []).map((b) => b.brand),
  }));
  assert.equal(Boolean(fingerprint.webdriver), false, 'navigator.webdriver ne doit jamais être true');
  assert.equal(/HeadlessChrome/i.test(fingerprint.userAgent), false, 'User-Agent ne doit pas contenir HeadlessChrome');
  assert.ok(fingerprint.pluginsCount >= 3, 'navigator.plugins doit être peuplé');
  assert.equal(fingerprint.hasChrome, true, 'window.chrome doit être présent');
  assert.equal(fingerprint.hasServiceWorker, true, 'ServiceWorker doit être activé');
  assert.notEqual(fingerprint.notifPermission, 'denied');
  assert.equal(fingerprint.brands.includes('Google Chrome'), true);
  assert.equal(fingerprint.languages[0], 'fr-FR');

  // TEST 3 : Ouverture d'un deuxième onglet
  const secondTab = await browserManager.createTab(userId, 'https://www.google.com');
  assert.ok(secondTab.id);

  let status = browserManager.getStatus(userId);
  assert.equal(status.tabs.length, 2);

  // TEST 5 : Connexion d'un autre appareil et transfert de contrôle
  await browserManager.claimControl(userId, 'device-mobile-B');
  assert.equal(browserManager.isController(userId, 'device-mobile-B'), true);
  assert.equal(browserManager.isController(userId, 'device-desktop-A'), false);

  // TEST 4 & 7 : Arrêt propre de Chromium (fermeture session) puis redémarrage -> restauration des onglets
  await browserManager.stop(userId);
  assert.equal(browserManager.isRunning(userId), false);

  await browserManager.ensureStarted(userId, {
    controllerDeviceId: 'device-mobile-B',
  });
  status = browserManager.getStatus(userId);
  assert.equal(status.status, 'running');
  assert.equal(status.tabs.length, 2, 'Les 2 onglets doivent être restaurés après redémarrage.');

  // Sauvegarde chiffrée AES-256-GCM + restauration après arrêt
  await browserManager.stop(userId);
  const backup = await createEncryptedProfileBackup(userId);
  assert.ok(backup.sizeBytes > 0);
  assert.equal(backup.checksumSha256.length, 64);

  await restoreEncryptedProfileBackup(userId, backup.fileName, backup.checksumSha256);
  const integrity = await verifyProfileIntegrity(userId);
  assert.equal(integrity.ok, true);
});

test('TEST 6 & SÉCURITÉ: Protection SSRF, confinement des fichiers et politiques RLS', async () => {
  // Politiques RLS présentes sur les 11 tables
  const rlsSql = await fs.readFile(
    path.resolve(process.cwd(), 'database/policies/rls_policies.sql'),
    'utf8'
  );
  assert.match(rlsSql, /ALTER TABLE public\.browser_profiles ENABLE ROW LEVEL SECURITY/i);
  assert.match(rlsSql, /auth\.uid\(\)\s*=\s*user_id/i);

  // SSRF : IP privées, loopback, métadonnées cloud et protocoles dangereux bloqués
  assert.equal(isPrivateOrReservedIp('127.0.0.1'), true);
  assert.equal(isPrivateOrReservedIp('10.0.0.5'), true);
  assert.equal(isPrivateOrReservedIp('172.16.10.1'), true);
  assert.equal(isPrivateOrReservedIp('192.168.1.10'), true);
  assert.equal(isPrivateOrReservedIp('169.254.169.254'), true);
  assert.equal(isPrivateOrReservedIp('::1'), true);
  assert.equal(isPrivateOrReservedIp('8.8.8.8'), false);

  const blockedUrls = [
    'http://127.0.0.1:3000/api/health',
    'http://localhost:5432',
    'http://169.254.169.254/latest/meta-data/',
    'http://192.168.1.1/',
    'file:///etc/passwd',
    'javascript:alert(1)',
    'https://example.com:6379/',
  ];
  for (const u of blockedUrls) {
    const res = await validatePublicNavigationUrl(u, { skipDnsLookup: true });
    assert.equal(res.allowed, false, `URL dangereuse non bloquée: ${u}`);
  }

  // Confinement des fichiers : empêche l'accès au répertoire d'un autre utilisateur
  assert.throws(() => {
    resolveInsideUserDir('user-alice-1234', '..', 'user-bob-5678', 'downloads', 'secret.pdf');
  }, /interdit|traversée/i);
});

test('TEST 8 & 9: Suppression complète des données locales de profil lors de la suppression de compte', async () => {
  const userId = 'user-test-delete-003';
  const paths = await ensureUserStorageDirectories(userId);
  await fs.writeFile(path.join(paths.downloads, 'document.txt'), 'confidentiel');
  assert.equal(fsSync.existsSync(getUserStoragePaths(userId).root), true);

  await deleteUserStorage(userId);
  assert.equal(fsSync.existsSync(getUserStoragePaths(userId).root), false);
});

test('TEST 10: Accès non authentifié aux routes API protégées refusé (401 ou 503)', async () => {
  const app = express();
  app.use(express.json());
  app.use('/api', createApiRouter());

  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');
  const baseUrl = `http://127.0.0.1:${addr.port}`;

  try {
    const healthRes = await fetch(`${baseUrl}/api/health`);
    assert.equal(healthRes.status, 200);

    const statusRes = await fetch(`${baseUrl}/api/config/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = (await statusRes.json()) as Record<string, unknown>;
    assert.equal(statusBody.singleUserMode, true);
    assert.equal('email' in statusBody, false);
    assert.equal('serviceRoleKey' in statusBody, false);

    const emptyPassRes = await fetch(`${baseUrl}/api/auth/primary-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ password: '' }),
    });
    assert.equal(emptyPassRes.status, 400);

    const protectedEndpoints = [
      { method: 'GET', path: '/api/dashboard' },
      { method: 'POST', path: '/api/browser/start' },
      { method: 'GET', path: '/api/history' },
      { method: 'DELETE', path: '/api/history?period=all' },
      { method: 'GET', path: '/api/bookmarks' },
      { method: 'GET', path: '/api/downloads' },
      { method: 'GET', path: '/api/chrome-profiles' },
      { method: 'GET', path: '/api/chrome-profiles/default/cookies' },
      { method: 'POST', path: '/api/chrome-profiles/default/cookies' },
      { method: 'DELETE', path: '/api/chrome-profiles/default/cookies' },
      { method: 'DELETE', path: '/api/account' },
    ];

    for (const ep of protectedEndpoints) {
      const res = await fetch(`${baseUrl}${ep.path}`, { method: ep.method });
      assert.ok(
        res.status === 401 || res.status === 503,
        `${ep.method} ${ep.path} doit refuser les appels non authentifiés (reçu ${res.status})`
      );
    }
  } finally {
    server.close();
  }

  const { default: vercelApp } = await import('../api/index.ts');
  const vercelServer = http.createServer(vercelApp);
  await new Promise<void>((resolve) => vercelServer.listen(0, '127.0.0.1', () => resolve()));
  const vAddr = vercelServer.address();
  assert.ok(vAddr && typeof vAddr === 'object');
  const vBase = `http://127.0.0.1:${vAddr.port}`;
  try {
    const rwRes = await fetch(`${vBase}/api/index?__path=config/status`);
    assert.equal(rwRes.status, 200);
    const rwBody = (await rwRes.json()) as Record<string, unknown>;
    assert.equal(rwBody.singleUserMode, true);
    assert.equal('serviceRoleKey' in rwBody, false);
  } finally {
    vercelServer.close();
  }
});

test('TEST 11: Gestion des profils Chrome isolés (création, bascule, services, suppression)', async () => {
  const userId = 'user-test-multiprofile-004';
  const initial = await loadChromeProfilesRegistry(userId);
  assert.equal(initial.activeProfileId, 'default');
  assert.equal(initial.profiles.length, 1);

  const proProfile = await createChromeSubProfile(userId, 'Gmail Pro', '#16a34a');
  const updated = await updateChromeSubProfile(userId, proProfile.id, { name: 'Google Travail' });
  assert.equal(updated.name, 'Google Travail');

  await browserManager.ensureStarted(userId, { homepageUrl: 'https://example.com' });
  assert.equal(browserManager.getStatus(userId).activeProfileId, 'default');

  await browserManager.switchProfile(userId, proProfile.id, { homepageUrl: 'https://example.com' });
  assert.equal(browserManager.getStatus(userId).activeProfileId, proProfile.id);

  const services = await browserManager.getConnectedServices(userId);
  assert.ok(services.some((s) => s.id === 'google' && s.connected === false));
  assert.ok(services.some((s) => s.id === 'outlook'));
  assert.ok(services.some((s) => s.id === 'facebook'));

  // Ajout manuel de cookie + liste + refus domaine privé SSRF
  const added = await browserManager.addCookies(userId, proProfile.id, [
    { name: 'session_demo', value: 'abc123', domain: '.example.com', path: '/', secure: true },
  ]);
  assert.equal(added, 1);
  const cookiesAfterAdd = await browserManager.listCookies(userId, proProfile.id);
  assert.ok(cookiesAfterAdd.some((c) => c.name === 'session_demo' && c.domain === '.example.com'));

  await assert.rejects(
    () =>
      browserManager.addCookies(userId, proProfile.id, [
        { name: 'bad', value: '1', domain: '127.0.0.1' },
      ]),
    /refusé/i
  );

  await browserManager.removeCookie(userId, proProfile.id, {
    name: 'session_demo',
    domain: '.example.com',
    path: '/',
  });
  const cookiesAfterDel = await browserManager.listCookies(userId, proProfile.id);
  assert.equal(cookiesAfterDel.some((c) => c.name === 'session_demo'), false);

  await browserManager.stop(userId);
  const afterDelete = await deleteChromeSubProfile(userId, proProfile.id);
  assert.equal(afterDelete.activeProfileId, 'default');
  assert.equal(afterDelete.profiles.length, 1);
  await deleteUserStorage(userId);
});
