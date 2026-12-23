import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { readFileSync, statSync } from 'node:fs';
import { extname, join, normalize } from 'node:path';
import { liveSnapshot, type LoadOptions } from './snapshot.ts';

const ROOT = join(import.meta.dirname, '..');
const PUBLIC_DIR = join(ROOT, 'public');
const DEFAULT_RUNS = join(ROOT, '..', 'runs');

function env(name: string, fallback: string): string {
  return process.env[name] && process.env[name]!.length > 0 ? process.env[name]! : fallback;
}

function options(): LoadOptions {
  return {
    runsDir: env('RUNS_DIR', DEFAULT_RUNS),
    suiteSize: Number.parseInt(env('SUITE_SIZE', '50'), 10) || 50,
    targetHours: Number.parseInt(env('TARGET_HOURS', '6'), 10) || 6,
    branch: env('GIT_BRANCH', ''),
  };
}

const MIME: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon',
};

function send(res: ServerResponse, status: number, body: string | Buffer, type: string): void {
  res.writeHead(status, {
    'Content-Type': type,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function json(res: ServerResponse, status: number, payload: unknown): void {
  send(res, status, JSON.stringify(payload), 'application/json; charset=utf-8');
}

function isSafePublicPath(rel: string): boolean {
  const cleaned = rel.replace(/^\/+/, '');
  if (cleaned.includes('..') || cleaned.includes('\\')) return false;
  const resolved = normalize(join(PUBLIC_DIR, cleaned));
  return resolved.startsWith(normalize(PUBLIC_DIR));
}

const RUN_DOCS: Record<string, string> = {
  '/runs/morning-report.md': 'morning-report.md',
  '/runs/report.md': 'report.md',
};

function serveRunDoc(urlPath: string, res: ServerResponse): boolean {
  const name = RUN_DOCS[urlPath];
  if (!name) return false;
  try {
    const body = readFileSync(join(options().runsDir, name));
    send(res, 200, body, 'text/markdown; charset=utf-8');
  } catch {
    send(res, 404, 'not found', 'text/plain; charset=utf-8');
  }
  return true;
}

function servePublic(urlPath: string, res: ServerResponse): void {
  const rel = urlPath === '/' ? 'index.html' : urlPath.replace(/^\/+/, '');
  if (!isSafePublicPath(rel)) {
    send(res, 403, 'forbidden', 'text/plain; charset=utf-8');
    return;
  }
  const file = join(PUBLIC_DIR, rel);
  try {
    if (!statSync(file).isFile()) {
      send(res, 404, 'not found', 'text/plain; charset=utf-8');
      return;
    }
    const body = readFileSync(file);
    send(res, 200, body, MIME[extname(file)] ?? 'application/octet-stream');
  } catch {
    send(res, 404, 'not found', 'text/plain; charset=utf-8');
  }
}

function handle(req: IncomingMessage, res: ServerResponse): void {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'HEAD') {
    send(res, 405, 'Dashboard is read-only', 'text/plain; charset=utf-8');
    return;
  }

  const host = req.headers.host ?? 'localhost';
  const url = new URL(req.url ?? '/', `http://${host}`);

  if (url.pathname === '/api/snapshot' || url.pathname === '/api/live') {
    json(res, 200, liveSnapshot(options()));
    return;
  }
  if (url.pathname === '/health') {
    json(res, 200, { ok: true, write: false });
    return;
  }
  if (serveRunDoc(url.pathname, res)) return;

  servePublic(url.pathname, res);
}

const port = Number.parseInt(env('PORT', '8787'), 10);
const host = env('HOST', '127.0.0.1');

export function createDashboardServer() {
  return createServer(handle);
}

export function startDashboardServer(listenPort = port) {
  const server = createDashboardServer();
  server.listen(listenPort, host, () => {
    process.stdout.write(`TestTrust dashboard (read-only) http://${host}:${listenPort}\n`);
    process.stdout.write(`Live data: GET /api/snapshot\n`);
    process.stdout.write(`Reads RUNS_DIR=${options().runsDir} — never writes.\n`);
  });
  return server;
}

const mainFile = import.meta.url.replace('file:///', '').replace('file://', '');
const argvFile = process.argv[1];
if (argvFile && (mainFile === argvFile || mainFile === argvFile.replace(/\\/g, '/'))) {
  startDashboardServer();
}