import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SUPPORTED_BROWSERS } from '../extension/manifests/generateManifest.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

function walkFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...walkFiles(full));
    } else {
      out.push(full);
    }
  }
  return out;
}

function main() {
  const pkg = JSON.parse(readFileSync(join(rootDir, 'package.json'), 'utf8'));
  const releaseDir = join(rootDir, 'dist', 'releases', `v${pkg.version}`);
  mkdirSync(releaseDir, { recursive: true });

  const checksums = [];
  for (const browser of SUPPORTED_BROWSERS) {
    const browserDir = join(rootDir, 'extension', 'dist-browsers', browser);
    if (!existsSync(browserDir)) {
      throw new Error(`Missing build for ${browser}. Run 'npm run build:all-browsers' first.`);
    }
    const files = walkFiles(browserDir);
    const hash = createHash('sha256');
    for (const f of files.sort()) {
      hash.update(f.replace(browserDir, ''));
      hash.update(readFileSync(f));
    }
    checksums.push(`${hash.digest('hex')}  friday-ai-${browser}-v${pkg.version}`);
  }

  const sumsFile = join(releaseDir, 'SHA256SUMS.txt');
  writeFileSync(sumsFile, checksums.join('\n') + '\n', 'utf8');
  console.log(`Release checksum manifest written to ${sumsFile}`);
}

main();
