import { describe, expect, it, vi } from 'vitest';
import {
  createInstallationIdReader,
  createMixpanelTracker,
  isInternalContext,
  parseAnalyticsEvent,
} from '../src/resolver/analytics.js';
import { createResolverHandlers } from '../src/resolver/handlers.js';

const INSTALLATION = '0b055caf-21fd-4fd0-ae3c-9d302855bf63';
const VIEW = { event: 'macro_viewed', service: 's3', result: 'displayed' } as const;
const NEVER = () => new Promise<never>(() => undefined);

const trackerWith = (options: Partial<Parameters<typeof createMixpanelTracker>[0]> = {}) =>
  createMixpanelTracker({
    token: 'test-token',
    getInstallationId: async () => INSTALLATION,
    send: async () => new Response('{}', { status: 200 }),
    now: () => new Date('2026-12-24T00:00:00.000Z'),
    createInsertId: () => 'insert-1',
    timeoutMs: 20,
    ...options,
  });

const handlersWith = (analytics?: ReturnType<typeof trackerWith>) => createResolverHandlers({
  repository: { read: async () => undefined, write: async () => undefined, delete: async () => undefined },
  validateWithAws: async () => undefined,
  now: () => new Date(),
  createRequestId: () => 'request-1',
  log: () => undefined,
  ...(analytics ? { analytics } : {}),
});

const MACRO_CONTEXT = { accountId: 'private-account', moduleKey: 'aws-widget-macro', cloudId: 'private-cloud', environmentType: 'PRODUCTION' };

describe('Mixpanel usage telemetry', () => {
  it('sends exactly the documented fields, including those strict import requires', async () => {
    const send = vi.fn(async () => new Response('{}', { status: 200 }));
    await trackerWith({ send }).track(VIEW, false);

    const [url, options] = send.mock.calls[0]! as unknown as [string, RequestInit];
    expect(url).toBe('https://api.mixpanel.com/import?strict=1');
    expect(JSON.parse(String(options.body))).toEqual([{
      event: 'macro_viewed',
      properties: {
        token: 'test-token',
        time: 1_798_070_400,
        $insert_id: 'insert-1',
        distinct_id: INSTALLATION,
        product_type: 'aws-widgets',
        is_internal: false,
        service: 's3',
        result: 'displayed',
      },
    }]);
  });

  it('does nothing when no deployment token is configured', async () => {
    const send = vi.fn();
    const getInstallationId = vi.fn();
    await trackerWith({ token: '', send, getInstallationId }).track(VIEW, false);
    expect(send).not.toHaveBeenCalled();
    expect(getInstallationId).not.toHaveBeenCalled();
  });

  it.each([
    ['delivery hangs', { send: NEVER }],
    ['delivery is rejected', { send: async () => { throw new Error('network'); } }],
    ['Mixpanel returns an error', { send: async () => new Response('', { status: 500 }) }],
    ['storage hangs', { getInstallationId: NEVER }],
    ['storage fails', { getInstallationId: async () => { throw new Error('storage'); } }],
    ['no token exists', { token: undefined }],
  ])('settles within its time limit without an error when %s', async (_name, options) => {
    await expect(trackerWith(options).track(VIEW, false)).resolves.toBeUndefined();
  }, 500);

  it('accepts only known values and drops every other field', () => {
    expect(parseAnalyticsEvent({ ...VIEW, resourceId: 'private', error: 'raw' })).toEqual(VIEW);
    expect(parseAnalyticsEvent({ event: 'credential_save_failed', secretAccessKey: 'private' }))
      .toEqual({ event: 'credential_save_failed' });
    for (const invalid of [
      undefined, [], {}, { event: 'other' },
      { ...VIEW, service: 'private-bucket' }, { ...VIEW, result: 'raw error' }, { ...VIEW, service: ['s3'] },
    ]) expect(() => parseAnalyticsEvent(invalid)).toThrow('INVALID_INPUT');
  });

  it('marks vendor sites and non-production environments as internal', () => {
    expect(isInternalContext({ environmentType: 'PRODUCTION', cloudId: 'customer' })).toBe(false);
    expect(isInternalContext({ environmentType: 'PRODUCTION', cloudId: 'bc8bb5b3-09d2-4932-b68c-9b56fab8e34a' })).toBe(true);
    expect(isInternalContext({ environmentType: 'DEVELOPMENT', cloudId: 'customer' })).toBe(true);
  });
});

describe('installation identifier', () => {
  it('gives concurrent first views of one installation the same identifier', async () => {
    let stored: string | undefined;
    let next = 0;
    const read = createInstallationIdReader({
      getSecret: async () => stored,
      setSecret: async (_key, value, options) => {
        if (stored && options.keyPolicy === 'FAIL_IF_EXISTS') throw new Error('KEY_EXISTS');
        stored = value;
      },
    }, () => `0b055caf-21fd-4fd0-ae3c-9d302855bf6${next++}`);

    const ids = await Promise.all([read(), read(), read()]);
    expect(new Set(ids).size).toBe(1);
    expect(await read()).toBe(ids[0]);
  });
});

describe('analytics.track operation', () => {
  it('waits for delivery, because Forge can freeze the function once it returns', async () => {
    let delivered = false;
    await handlersWith(trackerWith({
      timeoutMs: 1000,
      send: async () => {
        await new Promise((resolve) => setTimeout(resolve, 10));
        delivered = true;
        return new Response('{}', { status: 200 });
      },
    }))['analytics.track']({ payload: VIEW, context: MACRO_CONTEXT });
    expect(delivered).toBe(true);
  });

  it('never passes the account, site or extra payload fields to Mixpanel', async () => {
    const send = vi.fn(async () => new Response('{}', { status: 200 }));
    await handlersWith(trackerWith({ send }))['analytics.track']({
      payload: { ...VIEW, resourceId: 'private-bucket' }, context: MACRO_CONTEXT,
    });
    expect(send).toHaveBeenCalledOnce();
    expect(JSON.stringify(send.mock.calls)).not.toContain('private');
  });

  it('accepts each event only from the module that owns it', async () => {
    const send = vi.fn(async () => new Response('{}', { status: 200 }));
    const track = handlersWith(trackerWith({ send }))['analytics.track'];
    const settings = { ...MACRO_CONTEXT, moduleKey: 'aws-widgets-settings' };
    expect((await track({ payload: { event: 'credential_save_succeeded' }, context: settings })).ok).toBe(true);
    expect((await track({ payload: { event: 'credential_save_succeeded' }, context: MACRO_CONTEXT })).ok).toBe(false);
    expect((await track({ payload: VIEW, context: settings })).ok).toBe(false);
    expect(send).toHaveBeenCalledOnce();
  });
});
