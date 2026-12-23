import { randomUUID } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { USAGE_RESULTS, USAGE_SERVICES, type UsageEvent } from '../shared/usage';
import { PublicResolverError } from './errors';

const INSTALLATION_ID_KEY = 'aws.analytics.installation-id.v1';
const MIXPANEL_URL = 'https://api.mixpanel.com/import?strict=1';
const DELIVERY_TIMEOUT_MS = 3_000;

// The Mixpanel project is shared by several products; every event names its product.
const PRODUCT_TYPE = 'aws-widgets';

// Cloud IDs of the vendor's own Confluence sites. They are compared here and never sent.
const VENDOR_CLOUD_IDS: ReadonlySet<unknown> = new Set([
  'bc8bb5b3-09d2-4932-b68c-9b56fab8e34a',
  'c8bc76b2-2428-4bde-b3a4-bd2f7752b1b4',
  '476abcb3-f5b7-4724-b3ea-d223ecbf0b59',
  'deb1e712-596c-4279-8a95-a69bcfa9ff00',
  '73de73c0-5f25-4b19-997e-c54270f18fdb',
  '4eb6b8c0-ac37-475e-9630-4f112e5a349b',
  'b7dd685a-5431-41b1-8eee-36d1d5e4afba',
  'c78e721e-957f-402c-9b70-1df2227c2739',
  '9aa6bf17-897d-42ef-b67d-07c14b0ce3a9',
  'b7d7879b-4fd3-4e94-88dc-f956c83a4484',
  '1ec8c87a-4984-41a7-975b-82160f5497a5',
]);

export type AnalyticsTracker = {
  track(event: UsageEvent, isInternal: boolean): Promise<void>;
};

export const isInternalContext = (context: {
  cloudId?: unknown;
  environmentType?: unknown;
}): boolean => context.environmentType !== 'PRODUCTION' || VENDOR_CLOUD_IDS.has(context.cloudId);

const oneOf = <T extends string>(allowed: readonly T[], value: unknown): T => {
  const match = allowed.find((candidate) => candidate === value);
  if (match === undefined) throw new PublicResolverError('INVALID_INPUT');
  return match;
};

// Rebuilds the event from known values, so an unexpected field cannot be forwarded.
export const parseAnalyticsEvent = (payload: unknown): UsageEvent => {
  if (typeof payload !== 'object' || payload === null) throw new PublicResolverError('INVALID_INPUT');
  const event = oneOf(
    ['macro_viewed', 'credential_save_succeeded', 'credential_save_failed'],
    Reflect.get(payload, 'event'),
  );
  if (event !== 'macro_viewed') return { event };
  return {
    event,
    service: oneOf(USAGE_SERVICES, Reflect.get(payload, 'service')),
    result: oneOf(USAGE_RESULTS, Reflect.get(payload, 'result')),
  };
};

type InstallationIdStore = {
  getSecret(key: string): Promise<unknown>;
  setSecret(key: string, value: string, options: { keyPolicy: 'FAIL_IF_EXISTS' }): Promise<void>;
};

export const createInstallationIdReader = (
  store: InstallationIdStore,
  createId: () => string = randomUUID,
) => async (): Promise<string> => {
  const read = async (): Promise<string | undefined> => {
    const stored = await store.getSecret(INSTALLATION_ID_KEY);
    return typeof stored === 'string' ? stored : undefined;
  };
  const existing = await read();
  if (existing) return existing;
  const created = createId();
  try {
    await store.setSecret(INSTALLATION_ID_KEY, created, { keyPolicy: 'FAIL_IF_EXISTS' });
    return created;
  } catch (error: unknown) {
    // A page with several macros starts several first views at once. Only one write
    // wins; the others use the winner, or one site would be counted several times.
    const winner = await read();
    if (winner) return winner;
    throw error;
  }
};

export type TrackerOptions = {
  token: string | undefined;
  getInstallationId?: () => Promise<string>;
  send?: typeof fetch;
  now?: () => Date;
  createInsertId?: () => string;
  timeoutMs?: number;
};

// Best effort by contract: track() never rejects and never outlives the time limit.
export const createMixpanelTracker = ({
  token,
  getInstallationId = createInstallationIdReader(kvs),
  send = fetch,
  now = () => new Date(),
  createInsertId = randomUUID,
  timeoutMs = DELIVERY_TIMEOUT_MS,
}: TrackerOptions): AnalyticsTracker => ({
  track: async ({ event, ...properties }, isInternal) => {
    if (!token) return;
    const signal = AbortSignal.timeout(timeoutMs);
    const deliver = async (): Promise<void> => {
      const distinctId = await getInstallationId();
      const response = await send(MIXPANEL_URL, {
        method: 'POST',
        signal,
        headers: { Authorization: `Basic ${btoa(`${token}:`)}`, 'Content-Type': 'application/json' },
        body: JSON.stringify([{
          event,
          properties: {
            token,
            time: Math.floor(now().getTime() / 1000),
            $insert_id: createInsertId(),
            distinct_id: distinctId,
            product_type: PRODUCT_TYPE,
            is_internal: isInternal,
            ...properties,
          },
        }]),
      });
      // Status only: a response body or an error message could repeat the token.
      if (!response.ok) console.warn(JSON.stringify({ operation: 'analytics.track', deliveryStatus: response.status }));
    };
    const expired = new Promise<void>((resolve) => {
      signal.addEventListener('abort', () => resolve(), { once: true });
    });
    await Promise.race([deliver().catch(() => undefined), expired]);
  },
});
