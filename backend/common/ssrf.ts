import dns from 'node:dns/promises';
import net from 'node:net';

export interface SsrfValidationResult {
  allowed: boolean;
  reason?: string;
  normalizedUrl?: string;
}

const BLOCKED_HOSTNAMES = new Set([
  'localhost',
  'localhost.localdomain',
  'ip6-localhost',
  'ip6-loopback',
  'metadata',
  'metadata.google.internal',
  'metadata.goog',
  '169.254.169.254',
  '100.100.100.200',
  '0.0.0.0',
]);

// Ports autorisés pour la navigation web publique (empêche le scan de ports internes SSH, Redis, DB, CDP, VNC)
const ALLOWED_PORTS = new Set([80, 443, 8080, 8443]);

export function isPrivateOrReservedIp(ip: string): boolean {
  const cleanIp = ip.toLowerCase().trim();

  // Strip IPv6 zone index (e.g. fe80::1%eth0)
  const zoneIdx = cleanIp.indexOf('%');
  const bareIp = zoneIdx !== -1 ? cleanIp.slice(0, zoneIdx) : cleanIp;

  // Handle IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (bareIp.startsWith('::ffff:')) {
    const embedded = bareIp.slice(7);
    if (net.isIPv4(embedded)) {
      return isPrivateOrReservedIp(embedded);
    }
  }

  if (net.isIPv4(bareIp)) {
    const parts = bareIp.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => Number.isNaN(n) || n < 0 || n > 255)) {
      return true;
    }
    const [a, b] = parts;

    // 0.0.0.0/8 ("this network")
    if (a === 0) return true;
    // 10.0.0.0/8 (RFC1918 private)
    if (a === 10) return true;
    // 100.64.0.0/10 (Carrier-grade NAT / cloud internal)
    if (a === 100 && b >= 64 && b <= 127) return true;
    // 127.0.0.0/8 (loopback)
    if (a === 127) return true;
    // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
    if (a === 169 && b === 254) return true;
    // 172.16.0.0/12 (RFC1918 private)
    if (a === 172 && b >= 16 && b <= 31) return true;
    // 192.0.0.0/24, 192.0.2.0/24
    if (a === 192 && b === 0) return true;
    // 192.168.0.0/16 (RFC1918 private)
    if (a === 192 && b === 168) return true;
    // 198.18.0.0/15 (benchmarking)
    if (a === 198 && (b === 18 || b === 19)) return true;
    // 224.0.0.0/4 multicast & 240.0.0.0/4 reserved
    if (a >= 224) return true;

    return false;
  }

  if (net.isIPv6(bareIp)) {
    // :: unspecified, ::1 loopback
    if (bareIp === '::' || bareIp === '::1') return true;
    // Unique local fc00::/7 (fc.. or fd..)
    if (bareIp.startsWith('fc') || bareIp.startsWith('fd')) return true;
    // Link-local fe80::/10
    if (/^fe[89ab]/.test(bareIp)) return true;
    // Multicast ff00::/8
    if (bareIp.startsWith('ff')) return true;
    return false;
  }

  return true;
}

export async function validatePublicNavigationUrl(
  rawUrl: string,
  options: { skipDnsLookup?: boolean } = {}
): Promise<SsrfValidationResult> {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { allowed: false, reason: 'URL vide.' };
  }

  if (trimmed === 'about:blank') {
    return { allowed: true, normalizedUrl: 'about:blank' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { allowed: false, reason: 'Format d’URL invalide.' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return {
      allowed: false,
      reason: `Protocole interdit (${parsed.protocol}). Seuls http:// et https:// sont autorisés.`,
    };
  }

  const hostname = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
  if (!hostname || BLOCKED_HOSTNAMES.has(hostname) || hostname.endsWith('.internal') || hostname.endsWith('.local')) {
    return {
      allowed: false,
      reason: 'Accès interdit aux hôtes locaux ou endpoints internes.',
    };
  }

  const port = parsed.port ? Number(parsed.port) : parsed.protocol === 'https:' ? 443 : 80;
  if (!Number.isInteger(port) || !ALLOWED_PORTS.has(port)) {
    return {
      allowed: false,
      reason: `Port réseau non autorisé (${port}).`,
    };
  }

  if (net.isIP(hostname)) {
    if (isPrivateOrReservedIp(hostname)) {
      return {
        allowed: false,
        reason: 'Accès interdit aux adresses IP privées, locales ou de métadonnées.',
      };
    }
    return { allowed: true, normalizedUrl: parsed.toString() };
  }

const dnsValidationCache = new Map<string, { allowed: boolean; expiresAt: number }>();

  if (!options.skipDnsLookup) {
    const cached = dnsValidationCache.get(hostname);
    if (cached && cached.expiresAt > Date.now()) {
      if (!cached.allowed) {
        return {
          allowed: false,
          reason: 'Le domaine résout vers une adresse IP privée ou interne interdite.',
        };
      }
      return { allowed: true, normalizedUrl: parsed.toString() };
    }

    try {
      const addresses = await dns.lookup(hostname, { all: true });
      if (!addresses || addresses.length === 0) {
        return { allowed: false, reason: 'Nom de domaine introuvable.' };
      }
      for (const entry of addresses) {
        if (isPrivateOrReservedIp(entry.address)) {
          dnsValidationCache.set(hostname, { allowed: false, expiresAt: Date.now() + 60_000 });
          return {
            allowed: false,
            reason: 'Le domaine résout vers une adresse IP privée ou interne interdite.',
          };
        }
      }
      dnsValidationCache.set(hostname, { allowed: true, expiresAt: Date.now() + 60_000 });
    } catch {
      // Laisse Chromium gérer les erreurs DNS transitoires sur des domaines publics
    }
  }

  return { allowed: true, normalizedUrl: parsed.toString() };
}
