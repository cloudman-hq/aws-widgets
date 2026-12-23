import type { ResolverOperation } from '../shared/contracts.js';
import type { UsageEvent } from '../shared/usage.js';

type Invoke = (operation: ResolverOperation, payload: Record<string, unknown>) => Promise<unknown>;

// Never awaited and never throws: tracking must not delay or break a surface.
export const reportUsage = (invoke: Invoke, event: UsageEvent): void => {
  try {
    void invoke('analytics.track', event).catch(() => undefined);
  } catch {
    // The bridge itself is unavailable. There is nothing to tell the reader.
  }
};
