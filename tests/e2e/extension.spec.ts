import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { SUPPORTED_BROWSERS } from '../../extension/manifests/generateManifest.mjs';

test.describe('Cross-Browser Manifests & Security Policies', () => {
  test('emits valid MV3 manifests with strict CSP for all 5 browsers', () => {
    for (const browser of SUPPORTED_BROWSERS) {
      const manifestPath = join(process.cwd(), 'extension', 'dist-browsers', browser, 'manifest.json');
      expect(existsSync(manifestPath)).toBe(true);
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      expect(manifest.manifest_version).toBe(3);
      expect(manifest.content_security_policy.extension_pages).toContain("object-src 'none'");

      if (browser === 'firefox') {
        expect(manifest.permissions).not.toContain('offscreen');
        expect(manifest.browser_specific_settings?.gecko?.id).toBeTruthy();
      } else {
        expect(manifest.permissions).toContain('offscreen');
      }
    }
  });
});
