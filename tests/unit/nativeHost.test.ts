import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { assertPathAllowed, handleNativeRequest } from '../../native-host/src/index.js';

describe('Native Messaging Host Sandboxed Allowlist', () => {
  it('blocks path traversal outside allowlisted directories', () => {
    const allowed = [join(tmpdir(), 'friday-safe-dir')];
    expect(() => assertPathAllowed(join(allowed[0]!, '..', 'secret.txt'), allowed)).toThrow(
      /Access denied/
    );
  });

  it('writes, lists, moves, and deletes files inside allowlisted workspace', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'friday-nh-'));
    try {
      const target = join(dir, 'note.txt');
      const moved = join(dir, 'archive', 'note.txt');

      const writeRes = await handleNativeRequest(
        { id: '1', action: 'write_local_file', params: { path: target, content: 'hello friday' } },
        [dir]
      );
      expect(writeRes.ok).toBe(true);

      const listRes = await handleNativeRequest(
        { id: '2', action: 'list_local_files', params: { directory: dir } },
        [dir]
      );
      expect(listRes.ok).toBe(true);

      const moveRes = await handleNativeRequest(
        { id: '3', action: 'move_file', params: { source: target, destination: moved } },
        [dir]
      );
      expect(moveRes.ok).toBe(true);

      const delRes = await handleNativeRequest(
        { id: '4', action: 'delete_file', params: { fileIdOrPath: moved } },
        [dir]
      );
      expect(delRes.ok).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
