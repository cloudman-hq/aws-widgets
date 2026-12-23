// @vitest-environment happy-dom

import { beforeEach, describe, expect, it, vi } from 'vitest';
import { mountMacroView } from '../../src/frontend/macro-view.js';
import type { ResolverEnvelope, ResolverOperation, ResourceType } from '../../src/shared/contracts.js';

type Invoke = (operation: ResolverOperation, payload: unknown) => Promise<ResolverEnvelope<unknown>>;

const config = (resourceType: ResourceType = 'dynamodb') => ({
  schemaVersion: 1, region: 'ap-southeast-2', resourceType, resourceId: 'example-resource',
});
const contextFor = (value: unknown) => async () => ({ extension: { config: value } });
const viewOf = (fields: Array<{ key: string; label: string; value: string | string[] }>, resourceType: ResourceType = 'dynamodb') => ({
  ok: true as const,
  requestId: 'r',
  data: { ...config(resourceType), title: 'example-resource', fields, observedAt: '2026-12-24T00:00:00.000Z' },
});
const NAME = { key: 'tableName', label: 'Table name', value: 'example-resource' };
const COUNT = { key: 'itemCount', label: 'Item count', value: '0' };
const failure = (code: 'NOT_CONFIGURED' | 'PERMISSION_DENIED' | 'THROTTLED', retryable = false) =>
  ({ ok: false as const, error: { code, retryable }, requestId: 'r' });

let root: HTMLElement;
const invokeWith = (describeResult: () => Promise<ResolverEnvelope<unknown>>, track: Invoke = async () =>
  ({ ok: true, data: {}, requestId: 'r' })) => vi.fn<Invoke>((operation, payload) =>
  operation === 'resource.describe' ? describeResult() : track(operation, payload));
const tracked = (invoke: ReturnType<typeof invokeWith>) =>
  invoke.mock.calls.filter(([operation]) => operation === 'analytics.track').map(([, payload]) => payload);

describe('macro view usage result', () => {
  beforeEach(() => {
    document.body.innerHTML = '<main id="app"></main>';
    root = document.querySelector<HTMLElement>('#app')!;
  });

  it('reports a macro without settings as unconfigured, and does not count an attempt', async () => {
    const invoke = invokeWith(async () => viewOf([COUNT]));
    await mountMacroView(root, { invoke, getContext: contextFor(undefined) });
    expect(root.textContent).toContain('Configure this macro');
    expect(tracked(invoke)).toEqual([{ event: 'macro_viewed', service: 'unknown', result: 'unconfigured' }]);
  });

  it('separates a missing site credential from a failed AWS read', async () => {
    const missing = invokeWith(async () => failure('NOT_CONFIGURED'));
    await mountMacroView(root, { invoke: missing, getContext: contextFor(config('ec2')) });
    expect(tracked(missing)).toEqual([{ event: 'macro_viewed', service: 'ec2', result: 'unconfigured' }]);

    const denied = invokeWith(async () => failure('PERMISSION_DENIED'));
    await mountMacroView(root, { invoke: denied, getContext: contextFor(config('ecs')) });
    expect(tracked(denied)).toEqual([{ event: 'macro_viewed', service: 'ecs', result: 'read_failed' }]);
  });

  it('reports displayed only after AWS data is on the page', async () => {
    let textWhenTracked = '';
    const invoke = invokeWith(async () => viewOf([NAME, COUNT]), async () => {
      textWhenTracked = root.querySelector('.resource-fields')?.textContent ?? '';
      return { ok: true, data: {}, requestId: 'r' };
    });
    await mountMacroView(root, { invoke, getContext: contextFor(config()) });
    expect(textWhenTracked).toContain('Item count');
    expect(tracked(invoke)).toEqual([{ event: 'macro_viewed', service: 'dynamodb', result: 'displayed' }]);
  });

  it('counts a bucket without a policy, lifecycle rules or tags as displayed', async () => {
    const invoke = invokeWith(async () => viewOf([
      { key: 'bucketName', label: 'Bucket name', value: 'example-resource' },
      { key: 'defaultEncryption', label: 'Default encryption', value: 'AES256' },
    ], 's3'));
    await mountMacroView(root, { invoke, getContext: contextFor(config('s3')) });
    expect(tracked(invoke)).toEqual([{ event: 'macro_viewed', service: 's3', result: 'displayed' }]);
  });

  it('does not count a card that only repeats the configured name', async () => {
    const invoke = invokeWith(async () => viewOf([NAME]));
    await mountMacroView(root, { invoke, getContext: contextFor(config()) });
    expect(tracked(invoke)).toEqual([{ event: 'macro_viewed', service: 'dynamodb', result: 'read_failed' }]);
  });

  it('sends one result per view, however often the reader retries or refreshes', async () => {
    const describeResult = vi.fn(async (): Promise<ResolverEnvelope<unknown>> => viewOf([COUNT]))
      .mockResolvedValueOnce(failure('THROTTLED', true));
    const invoke = invokeWith(describeResult);
    await mountMacroView(root, { invoke, getContext: contextFor(config()) });
    root.querySelector('button')!.click();
    await vi.waitFor(() => expect(root.textContent).toContain('Item count'));
    root.querySelector('button')!.click();
    await vi.waitFor(() => expect(describeResult).toHaveBeenCalledTimes(3));
    expect(tracked(invoke)).toEqual([{ event: 'macro_viewed', service: 'dynamodb', result: 'read_failed' }]);
  });

  it('reports a failed Forge context as read_failed and still lets the page show its fallback', async () => {
    const invoke = invokeWith(async () => viewOf([COUNT]));
    await expect(mountMacroView(root, { invoke, getContext: async () => { throw new Error('context'); } }))
      .rejects.toThrow('context');
    expect(tracked(invoke)).toEqual([{ event: 'macro_viewed', service: 'unknown', result: 'read_failed' }]);
  });

  it.each<[string, Invoke]>([
    ['throws', () => { throw new Error('bridge unavailable'); }],
    ['rejects', async () => { throw new Error('bridge unavailable'); }],
    ['never answers', () => new Promise(() => undefined)],
  ])('shows the same resource, with no wait and no error, when tracking %s', async (_name, track) => {
    const working = invokeWith(async () => viewOf([NAME, COUNT]));
    await mountMacroView(root, { invoke: working, getContext: contextFor(config()) });
    const expected = root.innerHTML;

    await mountMacroView(root, { invoke: invokeWith(async () => viewOf([NAME, COUNT]), track), getContext: contextFor(config()) });
    expect(root.innerHTML).toBe(expected);
    expect(expected).toContain('Item count');
  }, 500);
});
