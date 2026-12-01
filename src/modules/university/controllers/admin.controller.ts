import {
  BadRequestException,
  Body,
  Controller,
  Get,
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

@Controller('admin')
@UseGuards(JwtAuthGuard, RolesGuard)
export class AdminController {
  constructor(private readonly prisma: PrismaService) {}

  @Get('overview')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async getOverview(@CurrentUser() user: AuthenticatedUser) {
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
  }

  @Get('users')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async getUsers(@CurrentUser() user: AuthenticatedUser) {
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

  @Patch('users/:id/status')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async updateUserStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { status: 'ACTIVE' | 'SUSPENDED' },
  ) {
    if (!['ACTIVE', 'SUSPENDED'].includes(body.status)) {
      throw new BadRequestException('Invalid account status.');
    }
    const target = await this.prisma.user.findFirst({
      where: { id, universityId: user.universityId },
    });
    if (!target) {
      throw new BadRequestException('User not found in your university.');
    }
    return this.prisma.user.update({
      where: { id },
      data: { status: body.status },
      select: { id: true, fullName: true, email: true, role: true, status: true },
    });
  }

  @Patch('complaints/:id/status')
  @Roles('ADMIN', 'SUPER_ADMIN')
  async updateComplaintStatus(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() body: { status: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED' },
  ) {
    const existing = await this.prisma.complaint.findFirst({
      where: { id, universityId: user.universityId },
    });
    if (!existing) {
      throw new BadRequestException('Complaint not found in your university.');
    }
    return this.prisma.complaint.update({
      where: { id },
      data: { status: body.status },
    });
  }
}