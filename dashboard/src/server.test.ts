import type { Server } from 'node:http';
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createDashboardServer } from './server.ts';

let server: Server | undefined;
const tempDirs: string[] = [];
const originalRunsDir = process.env.RUNS_DIR;

async function startServer(): Promise<string> {
  const instance = createDashboardServer();
  server = instance;
  await new Promise<void>((resolve) => instance.listen(0, '127.0.0.1', resolve));
  const address = instance.address();
  if (!address || typeof address === 'string') throw new Error('Dashboard server did not bind a TCP port');
  return `http://127.0.0.1:${address.port}`;
}

afterEach(async () => {
  if (server) {
    await new Promise<void>((resolve, reject) =>
      server!.close((error) => (error ? reject(error) : resolve())),
    );
    server = undefined;
  }
  if (originalRunsDir === undefined) delete process.env.RUNS_DIR;
  else process.env.RUNS_DIR = originalRunsDir;
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('read-only dashboard HTTP server', () => {
  it('serves health and live snapshot endpoints without writing run data', async () => {
    const runsDir = mkdtempSync(join(tmpdir(), 'dashboard-empty-runs-'));
    tempDirs.push(runsDir);
    process.env.RUNS_DIR = runsDir;
    const base = await startServer();

    const health = await fetch(`${base}/health`);
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, write: false });

    for (const endpoint of ['/api/snapshot', '/api/live']) {
      const response = await fetch(`${base}${endpoint}`);
      const snapshot = await response.json();
      expect(response.status).toBe(200);
      expect(snapshot.tests).toEqual([]);
      expect(snapshot.sonarGate.status).toBe('UNKNOWN');
    }

    expect(readdirSync(runsDir)).toEqual([]);
  });

  it('allows only GET and HEAD and serves static files with safe headers and MIME types', async () => {
    const base = await startServer();

    const post = await fetch(base, { method: 'POST' });
    expect(post.status).toBe(405);
    expect(await post.text()).toBe('Dashboard is read-only');

    const home = await fetch(base);
    expect(home.status).toBe(200);
    expect(home.headers.get('content-type')).toContain('text/html');
    expect(home.headers.get('x-content-type-options')).toBe('nosniff');
    expect(await home.text()).toContain('TestTrust');

    const head = await fetch(base, { method: 'HEAD' });
    expect(head.status).toBe(200);
    expect(await head.text()).toBe('');

    const missing = await fetch(`${base}/not-found.svg`);
    expect(missing.status).toBe(404);
    expect(await missing.text()).toBe('not found');
  });

  it('serves allowlisted run reports and does not expose arbitrary run files', async () => {
    const runsDir = mkdtempSync(join(tmpdir(), 'dashboard-reports-'));
    tempDirs.push(runsDir);
    process.env.RUNS_DIR = runsDir;
    writeFileSync(join(runsDir, 'report.md'), '# Report\n');
    writeFileSync(join(runsDir, 'morning-report.md'), '# Morning report\n');
    writeFileSync(join(runsDir, 'private.json'), '{}');
    const base = await startServer();

    for (const path of ['/runs/report.md', '/runs/morning-report.md']) {
      const response = await fetch(`${base}${path}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('content-type')).toContain('text/markdown');
    }

    expect((await fetch(`${base}/runs/private.json`)).status).toBe(404);
  });

  it('returns a missing run document as 404', async () => {
    const runsDir = mkdtempSync(join(tmpdir(), 'dashboard-missing-reports-'));
    tempDirs.push(runsDir);
    process.env.RUNS_DIR = runsDir;
    const base = await startServer();

    expect((await fetch(`${base}/runs/report.md`)).status).toBe(404);
  });
});
