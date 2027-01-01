import { describe, expect, it } from 'vitest';
import { isTransientLockError } from '../scripts/build.mjs';

describe('Windows build lock classification', () => {
  it('recognises transient esbuild and dist file locks', () => {
    expect(isTransientLockError("Error: EBUSY: resource busy or locked, rename 'dist\\assets\\index.js' -> 'dist\\assets\\index.tmp'")).toBe(true);
    expect(isTransientLockError("Error: EPERM: operation not permitted, rename 'C:\\proj\\node_modules\\@esbuild\\win32-x64\\esbuild.exe'")).toBe(true);
    expect(isTransientLockError('The process cannot access the file because it is being used by another process: dist\\index.html')).toBe(true);
  });

  it('does not retry real source or type errors', () => {
    expect(isTransientLockError('src/App.tsx(1,2): error TS2304: Cannot find name x')).toBe(false);
    expect(isTransientLockError('SyntaxError: Unexpected token in JSON')).toBe(false);
    expect(isTransientLockError('error during build: RollupError: Could not resolve import')).toBe(false);
  });
});
