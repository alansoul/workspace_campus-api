/**
 * @file admin.controller.ts
 * @description Administrative endpoints for university admins to view campus metrics, manage user statuses, and resolve complaints.
 * @architecture Exposed under the `/admin` route prefix; protected by `JwtAuthGuard` and `RolesGuard` (`ADMIN` / `SUPER_ADMIN`), querying PostgreSQL directly via `PrismaService` scoped to `user.universityId`.
 */
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Optional,
  Param,
  Patch,
  UseGuards,
} from '@nestjs/common';
import { JwtAuthGuard } from '../../iam/guards/jwt-auth.guard.js';
import { RolesGuard } from '../../iam/guards/roles.guard.js';
import { Roles } from '../../iam/decorators/roles.decorator.js';
import { CurrentUser } from '../../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../../iam/guards/jwt-auth.guard.js';
import { PrismaService } from '../../../prisma.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';

/**
 * Controller handling university-scoped administrative operations.
 * All endpoints restrict access to `ADMIN` and `SUPER_ADMIN` roles within the caller's university tenant.
 */
@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminController {
  /** Injects PrismaService for direct tenant-scoped database queries and optional CacheService to reduce Neon hits. */
  constructor(
    private readonly prisma: PrismaService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Fetches the university profile, verified domains, and high-level activity counts
   * (students, notes, gigs, notices, events, and unresolved complaints).
   */
  @Get('overview')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async getOverview(@CurrentUser() user: AuthenticatedUser) {
    const computeOverview = async () => {
      // Step 1: Run all tenant-scoped profile and count queries concurrently to minimize response latency.
      const [
        university,
        studentCount,
        noteCount,
        gigCount,
        noticeCount,
        eventCount,
        pendingComplaintsCount,
      ] = await Promise.all([
        this.prisma.university.findUnique({
          where: { id: user.universityId },
          include: { domains: true },
        }),
        this.prisma.user.count({
          where: { universityId: user.universityId, role: 'STUDENT' },
        }),
        this.prisma.note.count({
          where: { universityId: user.universityId },
        }),
        this.prisma.gig.count({
          where: { universityId: user.universityId },
        }),
        // Why: Cast prisma to any for models accessed via dynamic Prisma delegate names.
        (this.prisma as any).notice.count({
          where: { universityId: user.universityId },
        }),
        (this.prisma as any).campusEvent.count({
          where: { universityId: user.universityId },
        }),
        this.prisma.complaint.count({
          where: { universityId: user.universityId, status: { not: 'RESOLVED' } },
        }),
      ]);

      // Step 2: Return the university info alongside aggregated dashboard metrics.
      return {
        university,
        metrics: {
          totalStudents: studentCount,
          totalNotes: noteCount,
          totalGigs: gigCount,
          totalNotices: noticeCount,
          totalEvents: eventCount,
          pendingComplaints: pendingComplaintsCount,
        },
      };
    };

    if (typeof this.cache?.getOrSet === 'function') {
      return this.cache.getOrSet(
        `univ:admin:overview:${user.universityId}`,
        20,
        computeOverview,
      );
    }
    return computeOverview();
  }

  /**
   * Lists the 100 most recently created user accounts belonging to the admin's university.
   */
  @Get('users')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async getUsers(@CurrentUser() user: AuthenticatedUser) {
    // Why: Explicit select projection ensures sensitive fields like password hashes are never exposed.
    return this.prisma.user.findMany({
      where: { universityId: user.universityId },
      select: {
        id: true,
        fullName: true,
        email: true,
        role: true,
        status: true,
        branch: true,
        semester: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 100,
    });
  }

  /**
   * Activates or suspends a user account within the admin's university.
   */
  @Patch('users/:id/status')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async updateUserStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { status: 'ACTIVE' | 'SUSPENDED' },
  ) {
    // Step 1: Reject unsupported status values before querying the database.
    if (!['ACTIVE', 'SUSPENDED'].includes(body.status)) {
      throw new BadRequestException('Invalid account status.');
    }
    // Step 2: Verify the target user belongs to the caller's university to prevent cross-tenant edits.
    const target = await this.prisma.user.findFirst({
      where: { id, universityId: user.universityId },
    });
    if (!target) {
      throw new BadRequestException('User not found in your university.');
    }
    // Step 3: Persist the updated status and return safe account fields.
    const updated = await this.prisma.user.update({
      where: { id },
      data: { status: body.status },
      select: { id: true, fullName: true, email: true, role: true, status: true },
    });
    if (this.cache) {
      await Promise.all([
        this.cache.del?.(`auth:user:${id}`) ?? Promise.resolve(),
        this.cache.del?.(`auth:optuser:${id}`) ?? Promise.resolve(),
        this.cache.bumpVersion?.(`auth:profile:ver:${id}`) ?? Promise.resolve(),
        this.cache.bumpVersion?.(`auth:sessver:${id}`) ?? Promise.resolve(),
        this.cache.del?.(`univ:admin:overview:${user.universityId}`) ?? Promise.resolve(),
      ]);
      this.cache.invalidatePrefix?.('admin:overview:');
    }
    return updated;
  }

  /**
   * Updates the resolution status (`PENDING`, `UNDER_REVIEW`, or `RESOLVED`) of a campus complaint.
   */
  @Patch('complaints/:id/status')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async updateComplaintStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { status: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED' },
  ) {
    // Step 1: Ensure the complaint exists and belongs to the admin's university.
    const existing = await this.prisma.complaint.findFirst({
      where: { id, universityId: user.universityId },
    });
    if (!existing) {
      throw new BadRequestException('Complaint not found in your university.');
    }
    // Step 2: Apply the new resolution status.
    const updated = await this.prisma.complaint.update({
      where: { id },
      data: { status: body.status },
    });
    if (this.cache) {
      await Promise.all([
        this.cache.del?.(`univ:admin:overview:${user.universityId}`) ?? Promise.resolve(),
        this.cache.bumpVersion?.(`univ:ver:${user.universityId}`) ?? Promise.resolve(),
      ]);
    }
    return updated;
  }
}