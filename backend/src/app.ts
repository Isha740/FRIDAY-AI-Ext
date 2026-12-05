import cors from '@fastify/cors';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { Redis } from 'ioredis';
import { loadConfig, type BackendConfig } from './config.js';
import { InMemoryDataStore, PostgresDataStore, type DataStore } from './db/store.js';
import { registerApprovalRoutes } from './routes/approvals.js';
import { registerAuditRoutes } from './routes/audit.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerDeviceRoutes } from './routes/devices.js';
import { registerHealthRoutes } from './routes/health.js';
import { registerOAuthRoutes } from './routes/oauth.js';
import { registerTaskRoutes } from './routes/tasks.js';
import { AIProviderService } from './services/ai/provider.js';
import { AuditService } from './services/audit.js';
import { RealtimeEventBus } from './services/events.js';
import { OAuthBrokerService } from './services/oauth.js';
import { TaskRunnerService } from './services/taskRunner.js';

export interface AppDependencies {
  config: BackendConfig;
  store: DataStore;
  audit: AuditService;
  events: RealtimeEventBus;
  ai: AIProviderService;
  oauth: OAuthBrokerService;
  taskRunner: TaskRunnerService;
  redis?: Redis;
}

export async function buildApp(options?: {
  config?: Partial<BackendConfig>;
  store?: DataStore;
}): Promise<{ app: FastifyInstance; deps: AppDependencies }> {
  const config = loadConfig(options?.config);
  const store: DataStore =
    options?.store ??
    (config.databaseUrl ? new PostgresDataStore(config.databaseUrl) : new InMemoryDataStore());

  let redis: Redis | undefined;
  if (config.redisUrl && !options?.store) {
    try {
      redis = new Redis(config.redisUrl, { lazyConnect: true, maxRetriesPerRequest: 2 });
      await redis.connect();
    } catch {
      redis = undefined;
    }
  }

  const app = Fastify({
    logger: config.nodeEnv === 'test' ? false : { level: 'info' },
  });

  await app.register(helmet, {
    contentSecurityPolicy: false,
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  await app.register(rateLimit, {
    max: config.rateLimitMaxRequests,
    timeWindow: config.rateLimitWindowMs,
    ...(redis ? { redis } : {}),
  });

  const audit = new AuditService(store);
  const events = new RealtimeEventBus();
  const ai = new AIProviderService(config);
  const oauth = new OAuthBrokerService(config, store, audit);
  const taskRunner = new TaskRunnerService(store, audit, oauth, events);

  registerHealthRoutes(app, { store });
  registerAuthRoutes(app, { config, store, audit, events, taskRunner });
  registerDeviceRoutes(app, { config, store, audit });
  registerTaskRoutes(app, { config, store, audit, ai, events, taskRunner });
  registerApprovalRoutes(app, { config, store, audit, events });
  registerOAuthRoutes(app, { config, store, oauth });
  registerAuditRoutes(app, { config, store, audit });

  app.addHook('onClose', async () => {
    await store.close();
    if (redis) await redis.quit();
  });

  return {
    app,
    deps: { config, store, audit, events, ai, oauth, taskRunner, redis },
  };
}
