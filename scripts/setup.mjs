import { execSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const rootDir = resolve(__dirname, '..');

function run(cmd, cwd = rootDir) {
  console.log(`> ${cmd}`);
  execSync(cmd, { cwd, stdio: 'inherit' });
}

function main() {
  const targetArg = process.argv.find((a) => a.startsWith('--dir='));
  const targetDir = targetArg ? resolve(targetArg.split('=')[1]) : rootDir;
  mkdirSync(targetDir, { recursive: true });

  console.log(`Setting up Friday AI in ${targetDir}`);

  if (!existsSync(join(targetDir, '.git'))) {
    run('git init -b main', targetDir);
  }

  const envExample = join(targetDir, '.env.example');
  const envFile = join(targetDir, '.env');
  if (existsSync(envExample) && !existsSync(envFile)) {
    copyFileSync(envExample, envFile);
    console.log('Created .env from .env.example');
  }

  const hooksDir = join(targetDir, '.git', 'hooks');
  if (existsSync(hooksDir)) {
    const prePushPath = join(hooksDir, 'pre-push');
    writeFileSync(
      prePushPath,
      '#!/bin/sh\nnode scripts/check-secrets.mjs || exit 1\n',
      { mode: 0o755 }
    );
    console.log('Installed .git/hooks/pre-push secret scanner.');
  }

  run('npm install', targetDir);
  run('node scripts/build.mjs --all-browsers', targetDir);

  console.log('\nSetup complete! Next steps:');
  console.log('1. Fill in AI_PROVIDER and API keys in .env (optional: mock works offline).');
  console.log('2. Start PostgreSQL + Redis via `docker compose up -d` or run in-memory dev mode.');
  console.log('3. Create GitHub repo via: gh repo create Isha740/FRIDAY-AI-Ext --public --source=. --push');
}

main();
