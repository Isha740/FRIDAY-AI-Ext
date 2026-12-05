import { mkdir, readdir, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export interface NativeHostRequest {
  id: string;
  action: 'list_local_files' | 'write_local_file' | 'move_file' | 'delete_file' | 'ping';
  params: Record<string, unknown>;
}

export interface NativeHostResponse {
  id: string;
  ok: boolean;
  data?: unknown;
  error?: string;
}

export function getAllowedDirectories(): string[] {
  const raw = process.env.FRIDAY_ALLOWED_DIRS;
  if (raw && raw.trim()) {
    return raw
      .split(',')
      .map((p) => resolve(p.trim()))
      .filter(Boolean);
  }
  return [resolve(join(homedir(), 'Documents', 'FridayWorkspace'))];
}

export function assertPathAllowed(targetPath: string, allowedDirs: string[]): string {
  const resolvedTarget = resolve(targetPath);
  const inside = allowedDirs.some((base) => {
    const resolvedBase = resolve(base);
    const rel = relative(resolvedBase, resolvedTarget);
    return rel === '' || (!rel.startsWith('..') && !isAbsolute(rel));
  });
  if (!inside) {
    throw new Error(
      `Access denied by native-host policy: "${resolvedTarget}" is outside allowed directories.`
    );
  }
  return resolvedTarget;
}

export async function handleNativeRequest(
  req: NativeHostRequest,
  allowedDirs = getAllowedDirectories()
): Promise<NativeHostResponse> {
  try {
    switch (req.action) {
      case 'ping':
        return { id: req.id, ok: true, data: { alive: true, allowedDirs } };

      case 'list_local_files': {
        const dir = assertPathAllowed(String(req.params.directory ?? allowedDirs[0]), allowedDirs);
        await mkdir(dir, { recursive: true });
        const entries = await readdir(dir, { withFileTypes: true });
        return {
          id: req.id,
          ok: true,
          data: entries.map((e) => ({ name: e.name, isDirectory: e.isDirectory() })),
        };
      }

      case 'write_local_file': {
        const filePath = assertPathAllowed(String(req.params.path ?? ''), allowedDirs);
        await mkdir(dirname(filePath), { recursive: true });
        await writeFile(filePath, String(req.params.content ?? ''), 'utf8');
        return { id: req.id, ok: true, data: { path: filePath, written: true } };
      }

      case 'move_file': {
        const src = assertPathAllowed(String(req.params.source ?? ''), allowedDirs);
        const dst = assertPathAllowed(String(req.params.destination ?? ''), allowedDirs);
        await mkdir(dirname(dst), { recursive: true });
        await rename(src, dst);
        return { id: req.id, ok: true, data: { source: src, destination: dst, moved: true } };
      }

      case 'delete_file': {
        const target = assertPathAllowed(String(req.params.fileIdOrPath ?? ''), allowedDirs);
        await unlink(target);
        return { id: req.id, ok: true, data: { path: target, deleted: true } };
      }

      default:
        return { id: req.id, ok: false, error: `Unsupported native action: ${String(req.action)}` };
    }
  } catch (err) {
    return {
      id: req.id,
      ok: false,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

function writeNativeMessage(payload: NativeHostResponse): void {
  const json = Buffer.from(JSON.stringify(payload), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(json.length, 0);
  process.stdout.write(Buffer.concat([header, json]));
}

function startStdioLoop(): void {
  let buffer = Buffer.alloc(0);
  process.stdin.on('data', async (chunk: Buffer) => {
    buffer = Buffer.concat([buffer, chunk]);
    while (buffer.length >= 4) {
      const msgLen = buffer.readUInt32LE(0);
      if (buffer.length < 4 + msgLen) break;
      const body = buffer.subarray(4, 4 + msgLen).toString('utf8');
      buffer = buffer.subarray(4 + msgLen);
      try {
        const req = JSON.parse(body) as NativeHostRequest;
        const res = await handleNativeRequest(req);
        writeNativeMessage(res);
      } catch (err) {
        writeNativeMessage({
          id: 'unknown',
          ok: false,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  startStdioLoop();
}
