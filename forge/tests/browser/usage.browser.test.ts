// Runs the built macro in Chrome with the real resolver, tracker and DynamoDB adapter.
// Only the edges are replaced: the Forge bridge, Forge storage, AWS and Mixpanel.
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import type { Request } from '@forge/resolver';
import { chromium, type Browser, type Page } from 'playwright-core';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createMixpanelTracker } from '../../src/resolver/analytics.js';
import { createDynamoDbAdapter } from '../../src/resolver/aws/dynamodb.js';
import { createResolverHandlers } from '../../src/resolver/handlers.js';

const DIST = path.resolve(import.meta.dirname, '../../dist/macro-view');
const TYPES: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const CREDENTIAL = {
  schemaVersion: 1 as const,
  accessKeyId: 'FAKEACCESSKEY0001',
  secretAccessKey: 'fake-secret-access-key-for-this-test-only',
  updatedAt: '2026-12-24T00:00:00.000Z',
};
const configFor = (resourceId: string) =>
  ({ schemaVersion: 1, region: 'ap-southeast-2', resourceType: 'dynamodb', resourceId });

let server: Server;
let browser: Browser;
let page: Page | undefined;

type Scenario = { config?: unknown; hasCredential?: boolean; send?: typeof fetch };

const openMacro = async ({ config, hasCredential = true, send }: Scenario) => {
  const sent: Array<{ event: string; properties: Record<string, unknown> }> = [];
  const errors: string[] = [];
  const handlers = createResolverHandlers({
    repository: {
      read: async () => (hasCredential ? CREDENTIAL : undefined),
      write: async () => undefined,
      delete: async () => undefined,
    },
    validateWithAws: async () => undefined,
    now: () => new Date(),
    createRequestId: () => 'request-1',
    log: () => undefined,
    createResourceAdapter: () => createDynamoDbAdapter({
      describeTable: async ({ tableName }) => {
        if (tableName !== 'example-table') {
          throw Object.assign(new Error('private AWS text'), { name: 'ResourceNotFoundException' });
        }
        return { table: { tableName, tableStatus: 'ACTIVE', itemCount: 2 } };
      },
    }, 'ap-southeast-2', () => new Date()),
    analytics: createMixpanelTracker({
      token: 'test-token',
      getInstallationId: async () => '0b055caf-21fd-4fd0-ae3c-9d302855bf63',
      send: send ?? (async (_url, options) => {
        sent.push(...JSON.parse(String(options?.body)));
        return new Response('{}', { status: 200 });
      }),
    }),
  });

  page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.exposeFunction('callForge', async (command: string, call?: { functionKey: keyof typeof handlers; payload: unknown }) => {
    if (command === 'getContext') return { extension: { config } };
    if (command !== 'invoke' || !call) return undefined;
    return handlers[call.functionKey]({
      payload: call.payload,
      context: { accountId: 'private-account', cloudId: 'private-cloud', environmentType: 'PRODUCTION', moduleKey: 'aws-widget-macro' },
    } as Request<unknown>);
  });
  await page.addInitScript('globalThis.__bridge = { callBridge: (command, call) => globalThis.callForge(command, call) };');
  await page.goto(`http://127.0.0.1:${(server.address() as AddressInfo).port}/index.html`);
  return { page, sent, errors };
};

const usageOf = (event: { event: string; properties: Record<string, unknown> } | undefined) =>
  event && [event.event, event.properties.service, event.properties.result];

describe('usage result in a real browser', () => {
  beforeAll(async () => {
    server = createServer((request, response) => {
      const file = path.join(DIST, path.normalize(new URL(request.url ?? '/', 'http://local').pathname));
      readFile(file).then(
        (body) => response.writeHead(200, { 'content-type': TYPES[path.extname(file)] ?? 'application/octet-stream' }).end(body),
        () => response.writeHead(404).end(),
      );
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    browser = await chromium.launch({ channel: 'chrome' });
  }, 30_000);

  afterEach(async () => { await page?.close(); });
  afterAll(async () => {
    await browser?.close();
    server?.close();
  });

  it('shows the table and reports displayed', async () => {
    const { page, sent, errors } = await openMacro({ config: configFor('example-table') });
    await page.getByText('Item count').waitFor();
    expect(await page.getByText('ACTIVE', { exact: true }).first().isVisible()).toBe(true);
    await expect.poll(() => sent.length).toBe(1);
    expect(usageOf(sent[0])).toEqual(['macro_viewed', 'dynamodb', 'displayed']);
    expect(JSON.stringify(sent)).not.toMatch(/example-table|private|FAKE|fake-secret|ap-southeast/);

    await page.getByRole('button', { name: 'Refresh' }).click();
    await page.getByText('Item count').waitFor();
    await page.waitForTimeout(200);
    expect(sent).toHaveLength(1);
    expect(errors).toEqual([]);
  });

  it('shows a safe message for a missing table and reports read_failed', async () => {
    const { page, sent, errors } = await openMacro({ config: configFor('no-such-table') });
    await page.getByText('The AWS resource was not found in this region.').waitFor();
    await expect.poll(() => sent.length).toBe(1);
    expect(usageOf(sent[0])).toEqual(['macro_viewed', 'dynamodb', 'read_failed']);
    expect(JSON.stringify(sent)).not.toMatch(/no-such-table|private/);
    expect(await page.getByText('private AWS text').count()).toBe(0);
    expect(errors).toEqual([]);
  });

  it('separates a missing credential from a macro without settings', async () => {
    const noCredential = await openMacro({ config: configFor('example-table'), hasCredential: false });
    await noCredential.page.getByText('The AWS credential is not configured.').waitFor();
    await expect.poll(() => noCredential.sent.map(usageOf)).toEqual([['macro_viewed', 'dynamodb', 'unconfigured']]);
    await noCredential.page.close();

    const noConfig = await openMacro({});
    await noConfig.page.getByText('Configure this macro to choose an AWS resource.').waitFor();
    await expect.poll(() => noConfig.sent.map(usageOf)).toEqual([['macro_viewed', 'unknown', 'unconfigured']]);
  });

  it.each<[string, typeof fetch]>([
    ['never answers', () => new Promise<never>(() => undefined)],
    ['fails', async () => { throw new Error('network'); }],
  ])('shows the table without waiting when Mixpanel %s', async (_name, send) => {
    const { page, errors } = await openMacro({ config: configFor('example-table'), send });
    // Well inside the tracker's three-second limit, so the page cannot be waiting for it.
    await page.getByText('Item count').waitFor({ timeout: 1_500 });
    expect(await page.locator('#app').innerText()).not.toMatch(/error|could not/i);
    expect(errors).toEqual([]);
  });
});
