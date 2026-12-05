import { execSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createManifestForBrowser, SUPPORTED_BROWSERS } from '../extension/manifests/generateManifest.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

function run(cmd) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd: rootDir, stdio: 'inherit' });
}

function emitBrowserBundle(browser) {
  const baseDist = join(rootDir, 'extension', 'dist');
  const targetDir = join(rootDir, 'extension', 'dist-browsers', browser);
  rmSync(targetDir, { recursive: true, force: true });
  mkdirSync(targetDir, { recursive: true });
  cpSync(baseDist, targetDir, { recursive: true });

  const manifest = createManifestForBrowser(browser);
  writeFileSync(join(targetDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
  console.log(`Emitted ${browser} MV3 package -> ${targetDir}`);
}

function main() {
  const args = process.argv.slice(2);
  const allBrowsers = args.includes('--all-browsers');
  const browserArg = args.find((a) => a.startsWith('--browser='));
  const selectedBrowser = browserArg ? browserArg.split('=')[1] : 'chrome';

  // 1. Build shared first so downstream packages consume fresh declarations
  run('npm --workspace=@friday/shared run build');

  // 2. Build backend, native-host, phone-app, and extension core bundle
  run('npm --workspace=@friday/backend run build');
  run('npm --workspace=@friday/native-host run build');
  run('npm --workspace=@friday/phone-app run build');
  run('npm --workspace=@friday/extension run build');

  if (!existsSync(join(rootDir, 'extension', 'dist'))) {
    throw new Error('Extension Vite build output missing.');
  }

  // 3. Emit per-browser MV3 manifests (Section 14)
  const targets = allBrowsers ? SUPPORTED_BROWSERS : [selectedBrowser];
  for (const browser of targets) {
    emitBrowserBundle(browser);
  }
}

main();
