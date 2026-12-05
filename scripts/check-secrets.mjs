import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

const SECRET_PATTERNS = [
  /AIza[0-9A-Za-z\-_]{35}/g,
  /sk-[A-Za-z0-9]{20,}/g,
  /sk-ant-[A-Za-z0-9\-_]{20,}/g,
  /ghp_[A-Za-z0-9]{36}/g,
  /-----BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY-----/g,
];

function getTrackedFiles() {
  try {
    const output = execSync('git ls-files', { cwd: rootDir, encoding: 'utf8' });
    return output.split(/\r?\n/).filter(Boolean);
  } catch {
    return [];
  }
}

function main() {
  const files = getTrackedFiles();
  const findings = [];

  for (const rel of files) {
    if (rel.endsWith('.jpg') || rel.endsWith('.png') || rel.endsWith('.wasm')) continue;
    const full = join(rootDir, rel);
    try {
      const content = readFileSync(full, 'utf8');
      for (const regex of SECRET_PATTERNS) {
        regex.lastIndex = 0;
        if (regex.test(content)) {
          findings.push(`${rel}: matched ${regex.source}`);
        }
      }
    } catch {
      // Ignore unreadable binary/missing files
    }
  }

  if (findings.length > 0) {
    console.error('Potential secrets detected in tracked files:\n' + findings.join('\n'));
    process.exit(1);
  }
  console.log(`Secret scan passed (${files.length} tracked files checked).`);
}

main();
