export type AppView =
  | 'dashboard'
  | 'browser'
  | 'profiles'
  | 'history'
  | 'bookmarks'
  | 'downloads'
  | 'settings';

export interface ChromeSubProfileItem {
  id: string;
  name: string;
  color: string;
  createdAt: string;
  lastUsedAt: string;
  isActive: boolean;
  storageUsedBytes: number;
}

export interface ConnectedServiceItem {
  id: string;
  label: string;
  domain: string;
  connected: boolean;
  url: string;
}

export interface UserProfile {
  id: string;
  full_name: string;
  email: string;
  created_at: string;
  updated_at: string;
}

export interface BrowserProfile {
  id: string;
  user_id: string;
  profile_dir_name: string;
  status: 'running' | 'stopped' | 'error';
  storage_used_bytes: number;
  last_accessed_at: string | null;
  last_backup_at: string | null;
  integrity_status: 'verified' | 'needs_check' | 'restored';
}

export interface BrowserTab {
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

export interface HistoryItem {
  id: string;
  url: string;
  title: string;
  favicon_url: string | null;
  visited_at: string;
}

export interface BookmarkFolder {
  id: string;
  name: string;
  parent_id: string | null;
  position: number;
}

export interface BookmarkItem {
  id: string;
  folder_id: string | null;
  title: string;
  url: string;
  favicon_url: string | null;
  position: number;
  created_at: string;
}

export interface DownloadItem {
  id: string;
  file_name: string;
  relative_path: string;
  source_url: string;
  mime_type: string;
  size_bytes: number;
  received_bytes: number;
  status: 'in_progress' | 'completed' | 'failed' | 'cancelled';
  created_at: string;
}

export interface DeviceItem {
  id: string;
  device_fingerprint: string;
  device_name: string;
  device_type: 'desktop' | 'mobile' | 'tablet';
  user_agent: string | null;
  is_revoked: boolean;
  last_seen_at: string;
}

export interface BrowserSettings {
  id: string;
  user_id: string;
  homepage_url: string;
  search_engine: 'google' | 'duckduckgo' | 'qwant' | 'bing';
  record_history: boolean;
  cookie_policy: 'standard' | 'block_third_party';
  max_download_size_mb: number;
}

export interface StorageBackupItem {
  id: string;
  backup_file_name: string;
  checksum_sha256: string;
  size_bytes: number;
  status: 'completed' | 'restoring' | 'failed';
  created_at: string;
}

export interface DashboardMetrics {
  status: 'running' | 'stopped';
  lastAccessedAt: string | null;
  openTabsCount: number;
  bookmarksCount: number;
  recentHistoryCount: number;
  downloadsCount: number;
  storageUsedBytes: number;
  storageQuotaBytes: number;
  controllerDeviceId: string | null;
  connectedDevices: Array<{ deviceId: string; deviceName: string; deviceType: string }>;
  registeredDevicesCount: number;
}
