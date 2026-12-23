import { RESOURCE_TYPES, type ResourceType } from './contracts';

// The complete list of what a browser surface may report. Nothing else is accepted.
export const USAGE_SERVICES = [...RESOURCE_TYPES, 'unknown'] as const;
export const USAGE_RESULTS = ['unconfigured', 'read_failed', 'displayed'] as const;

export type UsageService = ResourceType | 'unknown';
export type UsageResult = (typeof USAGE_RESULTS)[number];
export type UsageEvent =
  | { event: 'macro_viewed'; service: UsageService; result: UsageResult }
  | { event: 'credential_save_succeeded' }
  | { event: 'credential_save_failed' };
