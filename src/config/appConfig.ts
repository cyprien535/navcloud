export interface SearchEngineOption {
  id: 'google' | 'duckduckgo' | 'qwant' | 'bing';
  label: string;
  searchUrlTemplate: string;
  homeUrl: string;
}

const buildPublicConfig =
  typeof __PUBLIC_APP_CONFIG__ !== 'undefined' ? __PUBLIC_APP_CONFIG__ : undefined;

export const APP_CONFIG = {
  appName: buildPublicConfig?.appName?.trim() || 'Cloud Browser',
  tagline: 'Espace de navigation privé et persistant',
  defaultHomepage: 'https://www.google.com',
  defaultSearchEngine: 'google' as const,
  maxDownloadSizeMb: 250,
  maxProfileStorageMb: 2048,
  searchEngines: [
    {
      id: 'google',
      label: 'Google',
      searchUrlTemplate: 'https://www.google.com/search?q=%s',
      homeUrl: 'https://www.google.com',
    },
    {
      id: 'duckduckgo',
      label: 'DuckDuckGo',
      searchUrlTemplate: 'https://duckduckgo.com/?q=%s',
      homeUrl: 'https://duckduckgo.com',
    },
    {
      id: 'qwant',
      label: 'Qwant',
      searchUrlTemplate: 'https://www.qwant.com/?q=%s',
      homeUrl: 'https://www.qwant.com',
    },
    {
      id: 'bing',
      label: 'Bing',
      searchUrlTemplate: 'https://www.bing.com/search?q=%s',
      homeUrl: 'https://www.bing.com',
    },
  ] satisfies SearchEngineOption[],
};

export function resolveNavigationInput(
  rawInput: string,
  engineId: SearchEngineOption['id'] = 'google'
): string {
  const trimmed = rawInput.trim();
  if (!trimmed) return APP_CONFIG.defaultHomepage;

  // Explicit http/https scheme
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }

  // Domain-like pattern without spaces (e.g. example.com, sub.domain.fr/path)
  if (!/\s/.test(trimmed) && /^[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}(:\d+)?(\/.*)?$/.test(trimmed)) {
    return `https://${trimmed}`;
  }

  // Fallback to search query
  const engine =
    APP_CONFIG.searchEngines.find((e) => e.id === engineId) || APP_CONFIG.searchEngines[0];
  return engine.searchUrlTemplate.replace('%s', encodeURIComponent(trimmed));
}
