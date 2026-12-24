import { createReadStream } from 'node:fs';
import { readdir, stat } from 'node:fs/promises';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { extname, resolve } from 'node:path';
import type { Plugin } from 'vite';

const ROUTE = '/@samples';
const ALLOWED = new Set(['.ai', '.eps']);
const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/** `bytes=a-b`, `bytes=a-` or `bytes=-n` as an inclusive range, or nothing when it makes no sense. */
export function parseRange(header: string, size: number): [number, number] | undefined {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1] && !m[2])) return undefined;
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
  const end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
  return start <= end && start < size ? [start, end] : undefined;
}

/**
 * Serves design files from folders on this computer to the test viewer.
 * `/@samples/` lists them. Read-only, only to this computer, and only names
 * that are actually in one of the folders.
 */
export function samples(folders: string[]): Plugin {
  const find = async () => {
    const found = new Map<string, string>();
    for (const folder of folders)
      for (const name of await readdir(folder).catch(() => [] as string[]))
        if (ALLOWED.has(extname(name).toLowerCase()) && !found.has(name)) found.set(name, resolve(folder, name));
    return found;
  };
  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const stop = (status: number) => {
      res.statusCode = status;
      res.end();
    };
    if (!LOOPBACK.has(req.socket.remoteAddress ?? '')) return stop(403);
    if (req.method !== 'GET' && req.method !== 'HEAD') return stop(405);
    const name = decodeURIComponent((req.url ?? '').split('?')[0]!.replace(/^\//, ''));
    const found = await find();
    if (!name) {
      res.setHeader('Content-Type', 'application/json');
      return void res.end(JSON.stringify([...found.keys()].sort()));
    }
    const path = found.get(name);
    if (!path) return stop(404);
    const { size, mtime } = await stat(path);
    res.setHeader('Last-Modified', mtime.toUTCString());
    res.setHeader('Accept-Ranges', 'bytes');
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('Cache-Control', 'no-store');
    const range = req.headers.range ? parseRange(req.headers.range, size) : undefined;
    if (req.headers.range && !range) {
      res.setHeader('Content-Range', `bytes */${size}`);
      return stop(416);
    }
    const [start, end] = range ?? [0, size - 1];
    if (range) {
      res.statusCode = 206;
      res.setHeader('Content-Range', `bytes ${start}-${end}/${size}`);
    }
    res.setHeader('Content-Length', end - start + 1);
    if (req.method === 'HEAD') return res.end();
    createReadStream(path, { start, end })
      .on('error', () => res.destroy())
      .pipe(res);
  };
  return {
    name: 'samples',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use(ROUTE, (req, res) => {
        handle(req, res).catch(() => {
          res.statusCode = 500;
          res.end();
        });
      });
    },
  };
}
