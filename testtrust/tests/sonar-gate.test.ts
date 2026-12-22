import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runSonarGate } from '../agents/sonar-gate';

const tempDirs: string[] = [];

function setup(properties: string): { propertiesPath: string; outputPath: string } {
  const dir = mkdtempSync(join(tmpdir(), 'testtrust-sonar-'));
  tempDirs.push(dir);
  const propertiesPath = join(dir, 'sonar-project.properties');
  writeFileSync(propertiesPath, properties);
  return { propertiesPath, outputPath: join(dir, 'result.json') };
}

function response(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status });
}

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('runSonarGate', () => {
  it('returns strict or non-strict outcomes when config is missing', async () => {
    const relaxed = await runSonarGate({ propertiesPath: null });
    const strict = await runSonarGate({ propertiesPath: null, strict: true });

    expect(relaxed).toMatchObject({ status: 'NO_CONFIG', passed: false, exitCode: 0 });
    expect(strict).toMatchObject({ status: 'NO_CONFIG', passed: false, exitCode: 1 });
  });

  it('rejects config without a project key without making API calls', async () => {
    const { propertiesPath, outputPath } = setup('# project omitted\nsonar.organization=example');
    const fetcher = vi.fn<typeof fetch>();

    const result = await runSonarGate({ propertiesPath, outputPath, fetcher });

    expect(result).toMatchObject({ status: 'NO_CONFIG', projectKey: null, exitCode: 0 });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('passes an OK gate and persists normalized conditions to the requested file', async () => {
    const { propertiesPath, outputPath } = setup('sonar.projectKey=org_project\n');
    const fetcher = vi.fn<typeof fetch>(async (input, init) => {
      expect(new Headers(init?.headers).get('authorization')).toBe('Bearer token-1');
      const url = String(input);
      if (url.includes('/qualitygates/')) {
        return response({
          projectStatus: {
            status: 'OK',
            conditions: [{ metricKey: 'coverage', status: 'OK', actualValue: '85', comparator: 'LT', errorThreshold: '80' }],
          },
        });
      }
      return response({ paging: { total: 3 } });
    });

    const result = await runSonarGate({
      propertiesPath,
      outputPath,
      host: 'https://sonar.example',
      token: 'token-1',
      fetcher,
    });

    expect(result).toMatchObject({ status: 'OK', passed: true, openIssues: 3, projectKey: 'org_project', exitCode: 0 });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toMatchObject({
      authMode: 'token',
      conditions: [{ metric: 'coverage', status: 'OK', actual: '85', threshold: 'LT 80' }],
    });
  });

  it('treats an unassigned gate as non-blocking and warns when issue details are unavailable', async () => {
    const { propertiesPath, outputPath } = setup('sonar.projectKey=demo\n');
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes('/qualitygates/')) return response({ projectStatus: { status: 'NONE' } });
      throw new Error('offline');
    });

    const result = await runSonarGate({ propertiesPath, outputPath, fetcher });

    expect(result).toMatchObject({ status: 'NONE', passed: false, openIssues: -1, exitCode: 0 });
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toMatchObject({
      warning: expect.stringContaining('issue search failed'),
      blocking: true,
    });
  });

  it('returns an error gate with a non-strict network fallback and preserves issue count', async () => {
    const { propertiesPath, outputPath } = setup('sonar.projectKey=demo\n');
    const fetcher = vi.fn<typeof fetch>(async (input) => {
      if (String(input).includes('/qualitygates/')) throw new Error('network down');
      return response({ paging: { total: 7 } });
    });

    const result = await runSonarGate({ propertiesPath, outputPath, fetcher });

    expect(result).toMatchObject({ status: 'ERROR', passed: false, openIssues: 7, exitCode: 0 });
    expect(JSON.parse(readFileSync(outputPath, 'utf8'))).toMatchObject({
      warning: expect.stringContaining('gate request failed'),
      blocking: false,
    });
  });

  it('fails strict network errors and HTTP errors, while handling missing issue totals', async () => {
    const { propertiesPath, outputPath } = setup('sonar.projectKey=demo\n');
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(response({}))
      .mockResolvedValueOnce(new Response('unavailable', { status: 503 }))
      .mockResolvedValueOnce(response({ paging: { total: 0 } }));

    const strictNetwork = await runSonarGate({
      propertiesPath,
      outputPath,
      strict: true,
      fetcher,
    });
    const httpFailure = await runSonarGate({
      propertiesPath,
      outputPath,
      strict: true,
      fetcher,
    });

    expect(strictNetwork).toMatchObject({ status: 'ERROR', openIssues: -1, exitCode: 1 });
    expect(httpFailure).toMatchObject({ status: 'ERROR', openIssues: 0, exitCode: 1 });
  });

  it('handles a successful but empty API response as an unknown status', async () => {
    const { propertiesPath, outputPath } = setup('sonar.projectKey=demo\n');
    const fetcher = vi.fn<typeof fetch>().mockImplementation(async () => response({}));

    const result = await runSonarGate({ propertiesPath, outputPath, fetcher });

    expect(result).toMatchObject({ status: 'UNKNOWN', openIssues: -1, exitCode: 1 });
    expect(JSON.parse(readFileSync(outputPath, 'utf8')).warning).toBeUndefined();
  });
});
