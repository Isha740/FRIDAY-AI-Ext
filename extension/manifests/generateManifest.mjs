import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const pkg = JSON.parse(readFileSync(join(__dirname, '..', 'package.json'), 'utf8'));

export const SUPPORTED_BROWSERS = ['chrome', 'edge', 'brave', 'opera', 'firefox'];

export function createManifestForBrowser(browser) {
  if (!SUPPORTED_BROWSERS.includes(browser)) {
    throw new Error(`Unsupported browser target: ${browser}`);
  }

  const isFirefox = browser === 'firefox';

  const permissions = ['storage', 'alarms', 'idle', 'activeTab', 'scripting', 'identity'];
  if (!isFirefox) {
    permissions.push('offscreen');
  }

  const manifest = {
    manifest_version: 3,
    name: 'Friday AI Assistant',
    short_name: 'Friday AI',
    version: pkg.version,
    description:
      'Voice-first, security-hardened AI browser assistant with passkey unlock, speaker verification, and phone approval.',
    permissions,
    optional_permissions: ['downloads', 'nativeMessaging', 'tabs'],
    host_permissions: ['http://localhost:8787/*', 'https://*/*'],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'none';",
    },
    action: {
      default_popup: 'popup/popup.html',
      default_title: 'Friday AI (Locked)',
    },
    options_page: 'options/options.html',
    background: isFirefox
      ? {
          scripts: ['background/serviceWorker.js'],
          type: 'module',
        }
      : {
          service_worker: 'background/serviceWorker.js',
          type: 'module',
        },
    content_scripts: [
      {
        matches: ['http://*/*', 'https://*/*'],
        js: ['content/contentScript.js'],
        run_at: 'document_idle',
      },
    ],
    commands: {
      _execute_action: {
        suggested_key: {
          default: 'Ctrl+Shift+F',
          mac: 'Command+Shift+F',
        },
        description: 'Open Friday AI popup',
      },
      'lock-friday': {
        suggested_key: {
          default: 'Ctrl+Shift+L',
          mac: 'Command+Shift+L',
        },
        description: 'Immediately lock Friday AI and abort active tasks',
      },
    },
  };

  if (isFirefox) {
    manifest.browser_specific_settings = {
      gecko: {
        id: 'friday-ai@isha740.github.io',
        strict_min_version: '121.0',
      },
    };
  }

  return manifest;
}
