import path from 'node:path';

export function getBrowserDataRoot(): string {
  if (process.env.BROWSER_DATA_DIR?.trim()) {
    return path.resolve(process.env.BROWSER_DATA_DIR.trim());
  }
  if (process.env.VERCEL === '1') {
    return path.resolve('/tmp', 'browser-data');
  }
  return path.resolve(process.cwd(), 'browser-data');
}

export function sanitizeSegment(segment: string): string {
  if (!/^[a-zA-Z0-9_-]{4,128}$/.test(segment)) {
    throw new Error('Identifiant utilisateur invalide pour le stockage.');
  }
  return segment;
}

export function resolveUserRootDir(userId: string): string {
  const safeId = sanitizeSegment(userId);
  const root = getBrowserDataRoot();
  const resolved = path.resolve(root, safeId);
  if (!resolved.startsWith(root + path.sep)) {
    throw new Error('Tentative de traversée de chemin détectée.');
  }
  return resolved;
}

export function resolveInsideUserDir(userId: string, ...subPaths: string[]): string {
  const userRoot = resolveUserRootDir(userId);
  const resolved = path.resolve(userRoot, ...subPaths);
  if (resolved !== userRoot && !resolved.startsWith(userRoot + path.sep)) {
    throw new Error('Chemin hors de l’espace personnel interdit.');
  }
  return resolved;
}
