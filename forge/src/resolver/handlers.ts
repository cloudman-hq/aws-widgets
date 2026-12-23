import type { Request } from '@forge/resolver';
import type { CredentialRepository } from './credentials/repository';
import { createCredentialOperations } from './credentials/operations';
import { authorizeModule, MACRO_MODULE_KEY, SETTINGS_MODULE_KEY } from './authorization';
import type { CredentialInput } from './schemas';
import { toSafeEnvelope, type SafeLogEvent } from './safety';
import { createResourceOperations } from './resources/operations';
import type { ResourceAdapterFactory } from './resources/types';
import { PublicResolverError } from './errors';
import { isInternalContext, parseAnalyticsEvent, type AnalyticsTracker } from './analytics';

type ResolverDependencies = {
  repository: CredentialRepository;
  validateWithAws: (credential: CredentialInput) => Promise<void>;
  now: () => Date;
  createRequestId: () => string;
  log: (event: SafeLogEvent) => void;
  createResourceAdapter?: ResourceAdapterFactory;
  analytics?: AnalyticsTracker;
};

export const createResolverHandlers = (dependencies: ResolverDependencies) => {
  const operations = createCredentialOperations(dependencies);
  const resourceOperations = createResourceOperations({
    repository: dependencies.repository,
    createAdapter: dependencies.createResourceAdapter ?? (() => {
      throw new PublicResolverError('INTERNAL_ERROR', true);
    }),
  });
  const credentialHandler =
    <T>(
      operation: 'credentials.status' | 'credentials.save' | 'credentials.delete',
      execute: (payload: unknown) => Promise<T>,
    ) =>
    ({ payload, context }: Request<unknown>) => {
      const requestId = dependencies.createRequestId();
      return toSafeEnvelope(
        requestId,
        operation,
        async () => {
          authorizeModule(context, SETTINGS_MODULE_KEY);
          return execute(payload);
        },
        dependencies.log,
      );
    };

  const resourceHandler =
    <T>(
      operation: 'resource.describe',
      execute: (payload: unknown) => Promise<T>,
    ) =>
    ({ payload, context }: Request<unknown>) => {
      const requestId = dependencies.createRequestId();
      return toSafeEnvelope(
        requestId,
        operation,
        async () => {
          authorizeModule(context, MACRO_MODULE_KEY);
          return execute(payload);
        },
        dependencies.log,
      );
    };

  return {
    'analytics.track': ({ payload, context }: Request<unknown>) => {
      const requestId = dependencies.createRequestId();
      return toSafeEnvelope(
        requestId,
        'analytics.track',
        async () => {
          const event = parseAnalyticsEvent(payload);
          authorizeModule(context, event.event === 'macro_viewed' ? MACRO_MODULE_KEY : SETTINGS_MODULE_KEY);
          // Awaited, because Forge can freeze the function once it returns. The browser
          // does not wait for this call.
          await dependencies.analytics?.track(event, isInternalContext(context));
          return { tracked: true };
        },
        dependencies.log,
      );
    },
    'credentials.status': credentialHandler('credentials.status', operations.status),
    'credentials.save': credentialHandler('credentials.save', operations.save),
    'credentials.delete': credentialHandler('credentials.delete', operations.delete),
    'resource.describe': resourceHandler('resource.describe', resourceOperations.describe),
  };
};
