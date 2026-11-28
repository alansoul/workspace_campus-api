import { describe, it, expect, vi } from 'vitest';
import { HealthController } from '../../../src/modules/health/health.controller.js';

describe('HealthController', () => {
  it('returns 200 ok with database latency and mail transport status when PostgreSQL is reachable', async () => {
    const prismaMock = {
      $queryRawUnsafe: vi.fn().mockResolvedValue([{ '?column?': 1 }]),
    };
    const mailMock = {
      getTransportStatus: vi.fn().mockReturnValue({
        activeProvider: 'brevo-https',
        configuredProviders: ['brevo-https'],
        fromEmail: 'Northstar Workspace <noreply@example.com>',
      }),
    };

    const controller = new HealthController(prismaMock as any, mailMock as any);
    const jsonMock = vi.fn();
    const statusMock = vi.fn().mockReturnValue({ json: jsonMock });
    const res: any = { status: statusMock };

    await controller.checkHealth(res);
    expect(statusMock).toHaveBeenCalledWith(200);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({
        status: 'ok',
        service: 'campus-api',
        checks: expect.objectContaining({
          database: expect.objectContaining({ ok: true }),
          mail: expect.objectContaining({ activeProvider: 'brevo-https' }),
        }),
      }),
    );
  });

  it('returns 503 degraded when database check fails', async () => {
    const prismaMock = {
      $queryRawUnsafe: vi.fn().mockRejectedValue(new Error('Connection refused')),
    };
    const mailMock = {
      getTransportStatus: vi.fn().mockReturnValue({
        activeProvider: 'console-only',
        configuredProviders: [],
        fromEmail: 'Northstar Workspace <onboarding@resend.dev>',
      }),
    };

    const controller = new HealthController(prismaMock as any, mailMock as any);
    const jsonMock = vi.fn();
    const statusMock = vi.fn().mockReturnValue({ json: jsonMock });
    const res: any = { status: statusMock };

    await controller.checkHealth(res);
    expect(statusMock).toHaveBeenCalledWith(503);
    expect(jsonMock).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'degraded' }),
    );
  });
});
