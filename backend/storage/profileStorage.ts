import fs from 'node:fs/promises';
import fsSync from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { resolveInsideUserDir, resolveUserRootDir } from '../common/pathSafety.ts';
import { decryptBuffer, encryptBuffer, sha256Hex } from '../common/crypto.ts';

const execFileAsync = promisify(execFile);

export interface ChromeSubProfileMeta {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  lastUsedAt: string;
}

export interface ChromeProfilesRegistry {
  activeProfileId: string;
  profiles: ChromeSubProfileMeta[];
}

export interface UserStoragePaths {
  root: string;
  chromiumProfile: string;
  chromiumProfilesDir: string;
  downloads: string;
  backups: string;
  metadata: string;
  lockFile: string;
  tabsMetadataFile: string;
  profilesRegistryFile: string;
}

export function sanitizeProfileId(profileId?: string): string {
  const raw = (profileId || 'default').trim().toLowerCase();
  if (!raw || raw === 'default') return 'default';
  if (!/^[a-z0-9_-]{3,48}$/.test(raw)) {
    throw new Error('Identifiant de profil Chrome invalide.');
  }
  return raw;
}

export function getUserStoragePaths(userId: string, profileId = 'default'): UserStoragePaths {
  const safeProfileId = sanitizeProfileId(profileId);
  const isDefault = safeProfileId === 'default';
  return {
    root: resolveUserRootDir(userId),
    chromiumProfile: isDefault
      ? resolveInsideUserDir(userId, 'chromium-profile')
      : resolveInsideUserDir(userId, 'chromium-profiles', safeProfileId),
    chromiumProfilesDir: resolveInsideUserDir(userId, 'chromium-profiles'),
    downloads: resolveInsideUserDir(userId, 'downloads'),
    backups: resolveInsideUserDir(userId, 'backups'),
    metadata: resolveInsideUserDir(userId, 'metadata'),
    lockFile: isDefault
      ? resolveInsideUserDir(userId, 'metadata', 'process.lock')
      : resolveInsideUserDir(userId, 'metadata', `process-${safeProfileId}.lock`),
    tabsMetadataFile: isDefault
      ? resolveInsideUserDir(userId, 'metadata', 'tabs.json')
      : resolveInsideUserDir(userId, 'metadata', `tabs-${safeProfileId}.json`),
    profilesRegistryFile: resolveInsideUserDir(userId, 'metadata', 'chrome-profiles.json'),
  };
}

export async function ensureUserStorageDirectories(
  userId: string,
  profileId = 'default'
): Promise<UserStoragePaths> {
  const paths = getUserStoragePaths(userId, profileId);
  await fs.mkdir(paths.root, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.chromiumProfile, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.chromiumProfilesDir, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.downloads, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.backups, { recursive: true, mode: 0o700 });
  await fs.mkdir(paths.metadata, { recursive: true, mode: 0o700 });
  return paths;
}

export async function loadChromeProfilesRegistry(userId: string): Promise<ChromeProfilesRegistry> {
  const paths = await ensureUserStorageDirectories(userId);
  const now = new Date().toISOString();
  const defaultMeta: ChromeSubProfileMeta = {
    id: 'default',
    name: 'Profil principal',
    color: '#2563eb',
    createdAt: now,
    lastUsedAt: now,
  };

  try {
    if (fsSync.existsSync(paths.profilesRegistryFile)) {
      const raw = await fs.readFile(paths.profilesRegistryFile, 'utf8');
      const parsed = JSON.parse(raw) as Partial<ChromeProfilesRegistry>;
      const list = Array.isArray(parsed.profiles) ? parsed.profiles : [];
      const hasDefault = list.some((p) => p.id === 'default');
      const profiles = hasDefault ? list : [defaultMeta, ...list];
      const activeId =
        parsed.activeProfileId && profiles.some((p) => p.id === parsed.activeProfileId)
          ? parsed.activeProfileId
          : 'default';
      return { activeProfileId: activeId, profiles };
    }
  } catch {
    // Fallback sur le profil principal par défaut
  }

  const initial: ChromeProfilesRegistry = {
    activeProfileId: 'default',
    profiles: [defaultMeta],
  };
  await saveChromeProfilesRegistry(userId, initial);
  return initial;
}

export async function saveChromeProfilesRegistry(
  userId: string,
  registry: ChromeProfilesRegistry
): Promise<void> {
  const paths = await ensureUserStorageDirectories(userId);
  await fs.writeFile(paths.profilesRegistryFile, JSON.stringify(registry, null, 2), {
    mode: 0o600,
  });
}

export async function createChromeSubProfile(
  userId: string,
  name: string,
  color = '#2563eb'
): Promise<ChromeSubProfileMeta> {
  const cleanName = name.trim().slice(0, 50);
  if (!cleanName) {
    throw new Error('Le nom du profil est obligatoire.');
  }
  const allowedColors = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#d97706', '#0891b2'];
  const safeColor = allowedColors.includes(color) ? color : '#2563eb';
  const registry = await loadChromeProfilesRegistry(userId);
  if (registry.profiles.length >= 12) {
    throw new Error('Limite maximale de 12 profils Chrome atteinte.');
  }

  const id = `prof_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
  const now = new Date().toISOString();
  const created: ChromeSubProfileMeta = {
    id,
    name: cleanName,
    color: safeColor,
    createdAt: now,
    lastUsedAt: now,
  };
  await ensureUserStorageDirectories(userId, id);
  registry.profiles.push(created);
  await saveChromeProfilesRegistry(userId, registry);
  return created;
}

export async function updateChromeSubProfile(
  userId: string,
  profileId: string,
  updates: { name?: string; color?: string }
): Promise<ChromeSubProfileMeta> {
  const safeId = sanitizeProfileId(profileId);
  const registry = await loadChromeProfilesRegistry(userId);
  const target = registry.profiles.find((p) => p.id === safeId);
  if (!target) {
    throw new Error('Profil Chrome introuvable.');
  }
  if (typeof updates.name === 'string') {
    const clean = updates.name.trim().slice(0, 50);
    if (!clean) throw new Error('Le nom du profil ne peut pas être vide.');
    target.name = clean;
  }
  if (typeof updates.color === 'string') {
    const allowedColors = ['#2563eb', '#16a34a', '#dc2626', '#9333ea', '#d97706', '#0891b2'];
    if (allowedColors.includes(updates.color)) {
      target.color = updates.color;
    }
  }
  await saveChromeProfilesRegistry(userId, registry);
  return target;
}

export async function setActiveChromeSubProfile(userId: string, profileId: string): Promise<ChromeProfilesRegistry> {
  const safeId = sanitizeProfileId(profileId);
  const registry = await loadChromeProfilesRegistry(userId);
  const target = registry.profiles.find((p) => p.id === safeId);
  if (!target) {
    throw new Error('Profil Chrome introuvable.');
  }
  target.lastUsedAt = new Date().toISOString();
  registry.activeProfileId = safeId;
  await ensureUserStorageDirectories(userId, safeId);
  await saveChromeProfilesRegistry(userId, registry);
  return registry;
}

export async function deleteChromeSubProfile(userId: string, profileId: string): Promise<ChromeProfilesRegistry> {
  const safeId = sanitizeProfileId(profileId);
  if (safeId === 'default') {
    throw new Error('Le profil principal ne peut pas être supprimé.');
  }
  const registry = await loadChromeProfilesRegistry(userId);
  const exists = registry.profiles.some((p) => p.id === safeId);
  if (!exists) {
    throw new Error('Profil Chrome introuvable.');
  }
  const targetPaths = getUserStoragePaths(userId, safeId);
  await fs.rm(targetPaths.chromiumProfile, { recursive: true, force: true }).catch(() => {});
  await fs.rm(targetPaths.tabsMetadataFile, { force: true }).catch(() => {});
  await fs.rm(targetPaths.lockFile, { force: true }).catch(() => {});

  registry.profiles = registry.profiles.filter((p) => p.id !== safeId);
  if (registry.activeProfileId === safeId) {
    registry.activeProfileId = 'default';
  }
  await saveChromeProfilesRegistry(userId, registry);
  return registry;
}

export async function calculateDirectorySize(dirPath: string): Promise<number> {
  if (!fsSync.existsSync(dirPath)) return 0;
  let total = 0;
  const entries = await fs.readdir(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    try {
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        total += await calculateDirectorySize(full);
      } else if (entry.isFile()) {
        const stat = await fs.stat(full);
        total += stat.size;
      }
    } catch {
      // Ignorer les fichiers transitoires supprimés entre-temps
    }
  }
  return total;
}

export async function cleanStaleChromiumLocks(userId: string, profileId = 'default'): Promise<void> {
  const paths = getUserStoragePaths(userId, profileId);
  const staleFiles = [
    path.join(paths.chromiumProfile, 'SingletonLock'),
    path.join(paths.chromiumProfile, 'SingletonSocket'),
    path.join(paths.chromiumProfile, 'SingletonCookie'),
    paths.lockFile,
  ];
  for (const target of staleFiles) {
    try {
      if (fsSync.existsSync(target)) {
        await fs.rm(target, { force: true });
      }
    } catch {
      // Ignore si absent
    }
  }
}

export async function verifyProfileIntegrity(userId: string): Promise<{
  ok: boolean;
  hasProfileData: boolean;
  storageUsedBytes: number;
}> {
  const paths = await ensureUserStorageDirectories(userId);
  const defaultDir = path.join(paths.chromiumProfile, 'Default');
  const hasProfileData = fsSync.existsSync(defaultDir);
  const storageUsedBytes = await calculateDirectorySize(paths.root);
  return {
    ok: true,
    hasProfileData,
    storageUsedBytes,
  };
}

export async function createEncryptedProfileBackup(userId: string): Promise<{
  fileName: string;
  sizeBytes: number;
  checksumSha256: string;
}> {
  const paths = await ensureUserStorageDirectories(userId);
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const fileName = `backup-${timestamp}.cbk`;
  const tempTar = path.join(paths.backups, `tmp-${timestamp}.tar.gz`);
  const backupOut = resolveInsideUserDir(userId, 'backups', fileName);

  const archiveTargets = ['chromium-profile', 'metadata'];
  if (fsSync.existsSync(paths.chromiumProfilesDir)) {
    archiveTargets.push('chromium-profiles');
  }

  try {
    // Archive chromium-profile, chromium-profiles et metadata (sans les backups récursifs)
    await execFileAsync('tar', ['-czf', tempTar, '-C', paths.root, ...archiveTargets]);
    const rawTar = await fs.readFile(tempTar);
    const encrypted = encryptBuffer(rawTar);
    await fs.writeFile(backupOut, encrypted, { mode: 0o600 });
    const checksumSha256 = sha256Hex(encrypted);
    return {
      fileName,
      sizeBytes: encrypted.length,
      checksumSha256,
    };
  } finally {
    await fs.rm(tempTar, { force: true }).catch(() => {});
  }
}

export async function restoreEncryptedProfileBackup(
  userId: string,
  fileName: string,
  expectedSha256?: string
): Promise<void> {
  if (!/^[a-zA-Z0-9._-]+\.cbk$/.test(fileName)) {
    throw new Error('Nom de sauvegarde invalide.');
  }
  const paths = await ensureUserStorageDirectories(userId);
  const backupPath = resolveInsideUserDir(userId, 'backups', fileName);
  const encrypted = await fs.readFile(backupPath);

  if (expectedSha256 && sha256Hex(encrypted) !== expectedSha256) {
    throw new Error('Échec de vérification d’intégrité de la sauvegarde (SHA-256).');
  }

  const decryptedTar = decryptBuffer(encrypted);
  const tempTar = path.join(paths.backups, `restore-${Date.now()}.tar.gz`);

  try {
    await fs.writeFile(tempTar, decryptedTar, { mode: 0o600 });
    await fs.rm(paths.chromiumProfile, { recursive: true, force: true });
    await fs.rm(paths.chromiumProfilesDir, { recursive: true, force: true });
    await fs.mkdir(paths.chromiumProfile, { recursive: true, mode: 0o700 });
    await fs.mkdir(paths.chromiumProfilesDir, { recursive: true, mode: 0o700 });
    await execFileAsync('tar', ['-xzf', tempTar, '-C', paths.root]);
    await cleanStaleChromiumLocks(userId);
  } finally {
    await fs.rm(tempTar, { force: true }).catch(() => {});
  }
}

export async function deleteUserStorage(userId: string): Promise<void> {
  const userRoot = resolveUserRootDir(userId);
  if (fsSync.existsSync(userRoot)) {
    await fs.rm(userRoot, { recursive: true, force: true });
  }
}
