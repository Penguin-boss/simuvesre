import { spawnSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');

const LOCK_PATTERN = /EBUSY|EPERM|EACCES|resource busy|being used by another process|UNKNOWN: unknown error, rename|cannot access the file|lock/i;
const BUILD_PATTERN = /esbuild|dist[\\/]|rename|unlink|rmdir|vite/i;

/** True for the transient Windows file-lock failures seen when esbuild or dist is held open. */
export function isTransientLockError(text) {
  return LOCK_PATTERN.test(text) && BUILD_PATTERN.test(text) && !/SyntaxError|Cannot find module|Type error/i.test(text);
}

function sleep(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function cleanDist() {
  const dist = resolve(root, 'dist');
  for (let attempt = 0; attempt < 4; attempt += 1) {
    try {
      rmSync(dist, { recursive: true, force: true, maxRetries: 6, retryDelay: 250 });
      return;
    } catch (error) {
      if (attempt === 3 || !isTransientLockError(String(error))) throw error;
      sleep(750 * (attempt + 1));
    }
  }
}

function printLockAdvice() {
  console.error('\n[build] A transient file lock persisted. Common Windows causes and fixes:');
  console.error('  1. Close running `npm run dev` / Vite / preview terminals (they keep esbuild services alive).');
  if (process.platform === 'win32') {
    console.error('  2. If no dev server is running, end stale esbuild helpers: taskkill /F /IM esbuild.exe');
    const list = spawnSync('tasklist', ['/FI', 'IMAGENAME eq esbuild.exe'], { encoding: 'utf8' });
    if (list.stdout && /esbuild\.exe/i.test(list.stdout)) {
      console.error('     esbuild.exe processes still present:\n' + list.stdout.trim().split(/\r?\n/).map((line) => '       ' + line).join('\n'));
    }
  }
  console.error('  3. Temporarily exclude the project folder or node_modules from real-time antivirus scanning, then rerun `npm run build`.');
  console.error('  4. Retry the build — output is written atomically by Vite once the lock is released.\n');
}

export function main() {
  const env = { ...process.env, NODE_ENV: process.env.NODE_ENV ?? 'production' };
  const tsc = resolve(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const vite = resolve(root, 'node_modules', 'vite', 'bin', 'vite.js');

  const typecheck = spawnSync(process.execPath, [tsc, '--noEmit'], { cwd: root, stdio: 'inherit', env });
  if (typecheck.status !== 0) return typecheck.status ?? 1;

  try {
    cleanDist();
  } catch (error) {
    console.error(`[build] Could not clear dist/: ${error instanceof Error ? error.message : String(error)}`);
    printLockAdvice();
    return 1;
  }

  const maxAttempts = 4;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const result = spawnSync(process.execPath, [vite, 'build'], { cwd: root, encoding: 'utf8', env });
    if (result.stdout) process.stdout.write(result.stdout);
    if (result.stderr) process.stderr.write(result.stderr);
    if (result.status === 0) return 0;

    const output = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
    if (attempt < maxAttempts && isTransientLockError(output)) {
      console.warn(`\n[build] Transient Windows file lock (attempt ${attempt}/${maxAttempts}); cleaning and retrying…\n`);
      sleep(1000 * attempt);
      try { cleanDist(); } catch { /* retry will surface the lock */ }
      continue;
    }
    if (isTransientLockError(output)) printLockAdvice();
    return result.status ?? 1;
  }
  return 1;
}

const invokedPath = process.argv[1] ? resolve(process.argv[1]) : '';
const ownPath = fileURLToPath(import.meta.url);
const directlyInvoked = invokedPath && (process.platform === 'win32' ? invokedPath.toLowerCase() === ownPath.toLowerCase() : invokedPath === ownPath);
if (directlyInvoked) process.exitCode = main();
