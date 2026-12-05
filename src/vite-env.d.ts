/// <reference types="vite/client" />

declare const __PUBLIC_APP_CONFIG__:
  | {
      appName?: string;
      supabaseUrl?: string;
      supabaseAnonKey?: string;
    }
  | undefined;
