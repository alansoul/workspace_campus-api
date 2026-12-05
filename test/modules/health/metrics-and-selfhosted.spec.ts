import { describe, expect, it, vi } from 'vitest';
import { HealthController } from '../../../src/modules/health/health.controller.js';
import { CacheService } from '../../../src/common/cache/cache.service.js';

describe('HealthController (/api/health & /api/metrics) & Self-Hosted Infrastructure', () => {
  it('exposes Prometheus text metrics for Postgres, Mongo, Cache, and Storage', async () => {
    const prisma: any = { $queryRawUnsafe: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const mail: any = {
      getTransportStatus: () => ({ activeProvider: 'smtp', configuredProviders: ['smtp'], fromEmail: 'noreply@uni.edu' }),
    };
    const storage: any = {
      getStatus: () => ({ activeProvider: 's3', persistent: true, r2Configured: true, cloudinaryConfigured: false }),
    };
    const mongo: any = {
      getStatus: () => ({ configured: true, connected: true, circuitOpen: false, database: 'northstar', lastError: null }),
    };
    const cache = new CacheService();
    await cache.set('k1', { ok: true }, 30);
    await cache.get('k1');

    const ctrl = new HealthController(prisma, mail, storage, mongo, cache);

    let statusCode = 0;
    let body = '';
    const headers: Record<string, string> = {};
    const res: any = {
      status(code: number) {
        statusCode = code;
        return this;
      },
      setHeader(k: string, v: string) {
        headers[k] = v;
        return this;
      },
      send(payload: string) {
        body = payload;
        return this;
      },
    };

    await ctrl.getMetrics(res);
    expect(statusCode).toBe(200);
    expect(headers['Content-Type']).toContain('text/plain');
    expect(body).toContain('northstar_postgres_up 1');
    expect(body).toContain('northstar_mongo_connected 1');
    expect(body).toContain('northstar_cache_l1_hits_total 1');
    expect(body).toContain('northstar_storage_persistent 1');
  });

  it('reports cache backend mode cleanly on /api/health', async () => {
    const prisma: any = { $queryRawUnsafe: vi.fn().mockResolvedValue([{ '?column?': 1 }]) };
    const mail: any = {
      getTransportStatus: () => ({ activeProvider: 'smtp', configuredProviders: ['smtp'], fromEmail: 'noreply@uni.edu' }),
    };
    const cache = new CacheService();
    const ctrl = new HealthController(prisma, mail, undefined, undefined, cache);

    let jsonBody: any = null;
    const res: any = {
      status() {
        return this;
      },
      json(payload: unknown) {
        jsonBody = payload;
        return this;
      },
    };

    await ctrl.checkHealth(res);
    expect(jsonBody.status).toBe('ok');
    expect(jsonBody.checks.cache.backend).toBe('memory');
    expect(typeof jsonBody.checks.ollamaConfigured).toBe('boolean');
  });
});
