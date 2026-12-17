import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { CacheService } from '../../src/common/cache/cache.service.js';
import { JwtAuthGuard } from '../../src/modules/iam/guards/jwt-auth.guard.js';
import { AuthService } from '../../src/modules/iam/services/auth.service.js';
import { UniversityService } from '../../src/modules/university/services/university.service.js';
import { MarketplaceService } from '../../src/modules/freelance/services/marketplace.service.js';
import { AdminAuditArchiveStore } from '../../src/modules/admin/stores/admin-audit-archive.store.js';
import { UniversityNoticeSearchStore } from '../../src/modules/university/stores/university-notice-search.store.js';
import { FreelanceNotificationStore } from '../../src/modules/freelance/stores/freelance-notification.store.js';
import * as crypto from 'crypto';

describe('Multi-DB Caching, Auth Grace & Fail-Open Projections', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });

  describe('CacheService versioned keys & single-flight counters', () => {
    it('serves warm cached reads without re-invoking loader and invalidates all parameterized keys on bumpVersion', async () => {
      const cache = new CacheService();
      let calls = 0;

      const first = await cache.getOrSetVersioned('univ:ver:u1', 'univ:notes:u1:CSE:1', 30, async () => {
        calls += 1;
        return [{ id: 'n1', calls }];
      });
      const second = await cache.getOrSetVersioned('univ:ver:u1', 'univ:notes:u1:CSE:1', 30, async () => {
        calls += 1;
        return [{ id: 'n1', calls }];
      });

      expect(calls).toBe(1);
      expect(second).toEqual(first);

      const nextVer = await cache.bumpVersion('univ:ver:u1');
      expect(nextVer).toBeGreaterThanOrEqual(1);

      const third = await cache.getOrSetVersioned('univ:ver:u1', 'univ:notes:u1:CSE:1', 30, async () => {
        calls += 1;
        return [{ id: 'n2', calls }];
      });

      expect(calls).toBe(2);
      expect(third).toEqual([{ id: 'n2', calls: 2 }]);

      cache.onModuleDestroy();
    });
  });

  describe('JwtAuthGuard & AuthService Redis Caching + Shared Refresh Grace', () => {
    it('caches hot user/session checks and invalidates immediately on session revocation', async () => {
      const cache = new CacheService();
      const jwt = new JwtService({ secret: 'multi-db-test-secret' });
      const token = await jwt.signAsync({
        sub: 'user-1',
        email: 'student@iiitnr.edu.in',
        role: 'STUDENT',
        universityId: 'uni-1',
        fullName: 'Student One',
        sid: 'sess-1',
      });

      let revoked = false;
      const userFindUnique = vi.fn().mockResolvedValue({
        id: 'user-1',
        status: 'ACTIVE',
        role: 'STUDENT',
        universityId: 'uni-1',
        university: { status: 'ACTIVE' },
      });
      const sessionFindUnique = vi.fn().mockImplementation(async () => ({
        isRevoked: revoked,
        expiresAt: new Date(Date.now() + 60_000),
      }));

      const prismaMock: any = {
        user: { findUnique: userFindUnique },
        session: {
          findUnique: sessionFindUnique,
          updateMany: vi.fn().mockImplementation(async () => {
            revoked = true;
            return { count: 1 };
          }),
        },
      };

      const guard = new JwtAuthGuard(jwt, prismaMock, cache);
      const authService = new AuthService(prismaMock, {} as any, {} as any, jwt, cache);
      const ctx = {
        switchToHttp: () => ({
          getRequest: () => ({ headers: { authorization: `Bearer ${token}` }, cookies: {} }),
        }),
      } as any;

      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      await expect(guard.canActivate(ctx)).resolves.toBe(true);
      // Warm Redis/L1 hit prevents hitting Neon twice within 25s
      expect(userFindUnique).toHaveBeenCalledTimes(1);
      expect(sessionFindUnique).toHaveBeenCalledTimes(1);

      // Revoking session immediately invalidates cached guard state
      await authService.revokeAllUserSessions('user-1');
      await expect(guard.canActivate(ctx)).rejects.toThrow(UnauthorizedException);

      cache.onModuleDestroy();
    });

    it('recovers rotated refresh tokens across instance restart via Redis grace without false global revocation', async () => {
      const sharedCache = new CacheService();
      const jwt = new JwtService({ secret: 'refresh-grace-test-secret' });
      const rawRefresh = 'raw-refresh-token-123';
      const incomingHash = crypto.createHash('sha256').update(rawRefresh).digest('hex');

      let sessionRow: any = {
        id: 'sess-old',
        userId: 'user-1',
        refreshTokenHash: incomingHash,
        isRevoked: false,
        expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
        user: {
          id: 'user-1',
          email: 'student@iiitnr.edu.in',
          role: 'STUDENT',
          universityId: 'uni-1',
          fullName: 'Student One',
        },
      };

      const updateManyMock = vi.fn();
      const prismaMock: any = {
        session: {
          findUnique: vi.fn().mockImplementation(async () => ({ ...sessionRow })),
          update: vi.fn().mockImplementation(async () => {
            sessionRow.isRevoked = true;
            return sessionRow;
          }),
          updateMany: updateManyMock,
          create: vi.fn().mockResolvedValue({
            id: 'sess-new',
            userId: 'user-1',
            isRevoked: false,
            expiresAt: new Date(Date.now() + 7 * 24 * 3600_000),
          }),
        },
      };

      const auth1 = new AuthService(prismaMock, {} as any, {} as any, jwt, sharedCache);
      const firstResult = await auth1.rotateRefreshToken(rawRefresh, 'Mobile', '127.0.0.1');
      expect(firstResult.accessToken).toBeTruthy();
      expect(firstResult.refreshToken).toBeTruthy();

      // Simulate cold Render restart / second replica by clearing static in-memory map & creating auth2
      (AuthService as any).refreshGraceCache.clear();
      const auth2 = new AuthService(prismaMock, {} as any, {} as any, jwt, sharedCache);

      const retriedResult = await auth2.rotateRefreshToken(rawRefresh, 'Mobile', '127.0.0.1');
      expect(retriedResult).toEqual(firstResult);
      // Must NEVER revoke all sessions when shared grace cache served the retry
      expect(updateManyMock).not.toHaveBeenCalled();

      // Explicit logout invalidates grace cache & revokes session
      await auth2.revokeSession(rawRefresh);
      expect(await sharedCache.get(`auth:grace:${incomingHash}`)).toBeNull();

      sharedCache.onModuleDestroy();
    });
  });

  describe('University & Marketplace Versioned Invalidation + Mongo Fail-Open', () => {
    it('invalidates university notices cache on createNotice and indexes notices in Mongo store', async () => {
      const cache = new CacheService();
      const noticeRows = [
        {
          id: 'n-1',
          universityId: 'uni-1',
          title: 'Mid-Sem Schedule',
          summary: 'Exam starts Monday',
          category: 'Examination',
          isImportant: true,
          dateStr: 'Dec 18',
          createdAt: new Date(),
        },
      ];
      const findManyMock = vi.fn().mockImplementation(async () => [...noticeRows]);
      const createMock = vi.fn().mockImplementation(async ({ data }: any) => {
        const created = { id: 'n-2', createdAt: new Date(), ...data };
        noticeRows.unshift(created);
        return created;
      });
      const prismaMock: any = {
        notice: { findMany: findManyMock, create: createMock },
      };
      const noticeSearchMock: any = {
        indexMany: vi.fn(),
        indexNotice: vi.fn(),
      };

      const svc = new UniversityService(
        prismaMock,
        {} as any,
        {} as any,
        {} as any,
        undefined,
        cache,
        noticeSearchMock,
      );

      const list1 = await svc.getNotices('uni-1');
      const list2 = await svc.getNotices('uni-1');
      expect(list1).toHaveLength(1);
      expect(list2).toHaveLength(1);
      expect(findManyMock).toHaveBeenCalledTimes(1);
      expect(noticeSearchMock.indexMany).toHaveBeenCalledTimes(1);

      await svc.createNotice('uni-1', 'user-1', {
        title: 'Holiday Notice',
        summary: 'Campus closed tomorrow',
      });
      expect(noticeSearchMock.indexNotice).toHaveBeenCalledTimes(1);

      const list3 = await svc.getNotices('uni-1');
      expect(list3).toHaveLength(2);
      expect(findManyMock).toHaveBeenCalledTimes(2);

      cache.onModuleDestroy();
    });

    it('invalidates marketplace job listings on createJob', async () => {
      const cache = new CacheService();
      const jobRows: any[] = [
        {
          id: 'j-1',
          title: 'Build NestJS Caching',
          description: 'Add Redis and Mongo',
          category: 'Development',
          visibilityScope: 'GLOBAL',
          status: 'OPEN',
          budgetMinMinor: 50000n,
          budgetMaxMinor: 100000n,
          requiredSkills: ['TypeScript'],
          client: null,
          university: null,
          organization: null,
        },
      ];
      const jobFindMany = vi.fn().mockImplementation(async () => [...jobRows]);
      const jobCount = vi.fn().mockImplementation(async () => jobRows.length);
      const jobCreate = vi.fn().mockImplementation(async ({ data }: any) => {
        const created = { id: 'j-2', ...data, university: null, organization: null };
        jobRows.unshift(created);
        return created;
      });
      const prismaMock: any = {
        job: { findMany: jobFindMany, count: jobCount, create: jobCreate },
      };

      const mkt = new MarketplaceService(prismaMock, { calculateJobMatch: vi.fn() } as any, cache);

      const page1 = await mkt.listJobs({ page: 1, limit: 20 } as any, undefined);
      const page2 = await mkt.listJobs({ page: 1, limit: 20 } as any, undefined);
      expect(page1.total).toBe(1);
      expect(page2.total).toBe(1);
      expect(jobFindMany).toHaveBeenCalledTimes(1);

      await mkt.createJob('client-1', null, {
        title: 'Flutter Performance Audit',
        description: 'Optimize mobile API polling interval',
        contractType: 'FIXED' as any,
        budgetMinMinor: 50000,
        budgetMaxMinor: 120000,
        requiredSkills: ['Flutter'],
      } as any);

      const page3 = await mkt.listJobs({ page: 1, limit: 20 } as any, undefined);
      expect(page3.total).toBe(2);
      expect(jobFindMany).toHaveBeenCalledTimes(2);

      cache.onModuleDestroy();
    });

    it('fails open across AdminAuditArchiveStore, UniversityNoticeSearchStore & FreelanceNotificationStore when Mongo is offline', async () => {
      const offlineMongo: any = {
        isConfigured: () => false,
        isAvailable: () => false,
        run: vi.fn().mockResolvedValue(null),
        fireAndForget: vi.fn(),
      };

      const auditStore = new AdminAuditArchiveStore(offlineMongo);
      const noticeStore = new UniversityNoticeSearchStore(offlineMongo);
      const notifStore = new FreelanceNotificationStore(offlineMongo);

      expect(await auditStore.listLogs({ take: 20 })).toBeNull();
      expect(await noticeStore.searchNotices('uni-1', 'exam')).toBeNull();
      expect(await notifStore.listUserNotifications('user-1')).toBeNull();

      // Write/backfill methods remain non-throwing no-ops
      expect(() =>
        auditStore.recordLog({ id: 'a1', action: 'TEST', targetType: 'User', targetId: 'u1' }),
      ).not.toThrow();
      expect(() =>
        noticeStore.indexNotice({ id: 'n1', universityId: 'u1', title: 'T', summary: 'S' }),
      ).not.toThrow();
      expect(() =>
        notifStore.upsertNotification({
          id: 'fn1',
          userId: 'u1',
          kind: 'INFO',
          title: 'T',
          body: 'B',
        }),
      ).not.toThrow();
      expect(() => notifStore.markAllRead('u1')).not.toThrow();
    });
  });
});
