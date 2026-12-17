/**
 * @file organizations.service.ts
 * @description Manages agency/team organizations, member invitations, role/revenue-share updates, and live agency overview metrics.
 * @architecture Service in the Freelance module (`campus-api/src/modules/freelance`); accesses `Organization`, `OrganizationMember`, `Contract`, `Proposal`, and `TimeEntry` models via `PrismaService`.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { OrganizationMemberStatus, OrganizationRole } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma.service.js';
import { toJsonSafe } from '../../../common/utils/bigint-json.util.js';
import {
  CreateOrganizationDto,
  InviteOrganizationMemberDto,
  UpdateOrganizationDto,
  UpdateOrganizationMemberDto,
} from '../dto/profiles-organizations.dto.js';

/**
 * Handles creation, membership governance, privilege-escalation guards, and performance rollups for agency organizations.
 */
@Injectable()
export class OrganizationsService {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Normalizes an organization name or explicit slug into a URL-safe lowercase slug with a random fallback.
   */
  private buildSlug(name: string, explicitSlug?: string): string {
    const source = (explicitSlug || name)
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 60);
    return source || `agency-${crypto.randomBytes(3).toString('hex')}`;
  }

  /**
   * Verifies that the caller is an ACTIVE organization member and optionally holds one of the allowed roles.
   */
  private async requireMembership(
    organizationId: string,
    userId: string,
    allowedRoles?: OrganizationRole[],
  ) {
    const member = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: { organizationId, userId },
      },
    });

    if (!member || member.status !== OrganizationMemberStatus.ACTIVE) {
      throw new ForbiddenException('You are not an active member of this organization.');
    }

    if (allowedRoles && !allowedRoles.includes(member.role)) {
      throw new ForbiddenException(
        `Organization action requires one of: ${allowedRoles.join(', ')}.`,
      );
    }

    return member;
  }

  /**
   * Creates an Agency organization and attaches the creator atomically as OWNER with 100% default share.
   */
  async createOrganization(ownerId: string, dto: CreateOrganizationDto) {
    // Step 1: Generate a URL-safe slug and append a short random suffix if that slug is already taken.
    const baseSlug = this.buildSlug(dto.name, dto.slug);
    const existingSlug = await this.prisma.organization.findUnique({
      where: { slug: baseSlug },
      select: { id: true },
    });

    const slug = existingSlug
      ? `${baseSlug}-${crypto.randomBytes(2).toString('hex')}`
      : baseSlug;

    // Step 2: Create the organization and enroll the creator as ACTIVE OWNER with 10,000 bps (100%) revenue share.
    const org = await this.prisma.organization.create({
      data: {
        name: dto.name.trim(),
        slug,
        description: dto.description?.trim() || null,
        logoUrl: dto.logoUrl?.trim() || null,
        website: dto.website?.trim() || null,
        specializations: [
          ...new Set((dto.specializations ?? []).map((s) => s.trim()).filter(Boolean)),
        ],
        ownerId,
        members: {
          create: {
            userId: ownerId,
            role: OrganizationRole.OWNER,
            status: OrganizationMemberStatus.ACTIVE,
            revenueShareBps: 10000,
          },
        },
      },
      include: {
        members: {
          include: {
            user: {
              select: { id: true, fullName: true, username: true, email: true, avatarUrl: true },
            },
          },
        },
      },
    });

    return toJsonSafe(org);
  }

  /**
   * Lists organizations where the caller holds an ACTIVE membership.
   */
  async listMyOrganizations(userId: string) {
    const memberships = await this.prisma.organizationMember.findMany({
      where: {
        userId,
        status: OrganizationMemberStatus.ACTIVE,
      },
      orderBy: { joinedAt: 'desc' },
      include: {
        organization: {
          include: {
            _count: { select: { members: true, contracts: true, jobs: true } },
          },
        },
      },
    });

    return toJsonSafe(
      memberships.map((m) => ({
        ...m.organization,
        myRole: m.role,
        myRevenueShareBps: m.revenueShareBps,
      })),
    );
  }

  /**
   * Returns organization profile and team roster to active members.
   */
  async getOrganizationDetail(orgId: string, callerId: string) {
    const callerMember = await this.requireMembership(orgId, callerId);

    const org = await this.prisma.organization.findUnique({
      where: { id: orgId },
      include: {
        members: {
          orderBy: { joinedAt: 'asc' },
          include: {
            user: {
              select: {
                id: true,
                fullName: true,
                username: true,
                email: true,
                avatarUrl: true,
              },
            },
          },
        },
      },
    });

    if (!org) {
      throw new NotFoundException('Organization not found');
    }

    return toJsonSafe({
      ...org,
      myRole: callerMember.role,
    });
  }

  /**
   * Updates organization profile (OWNER or MANAGER only).
   */
  async updateOrganization(orgId: string, callerId: string, dto: UpdateOrganizationDto) {
    await this.requireMembership(orgId, callerId, [
      OrganizationRole.OWNER,
      OrganizationRole.MANAGER,
    ]);

    const updated = await this.prisma.organization.update({
      where: { id: orgId },
      data: {
        ...(dto.name !== undefined ? { name: dto.name.trim() } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description?.trim() || null }
          : {}),
        ...(dto.logoUrl !== undefined ? { logoUrl: dto.logoUrl?.trim() || null } : {}),
        ...(dto.website !== undefined ? { website: dto.website?.trim() || null } : {}),
        ...(dto.specializations !== undefined
          ? {
              specializations: [
                ...new Set(dto.specializations.map((s) => s.trim()).filter(Boolean)),
              ],
            }
          : {}),
      },
    });

    return toJsonSafe(updated);
  }

  /**
   * Invites or attaches an account into the organization with strict privilege-escalation guards.
   */
  async inviteMember(orgId: string, callerId: string, dto: InviteOrganizationMemberDto) {
    const caller = await this.requireMembership(orgId, callerId, [
      OrganizationRole.OWNER,
      OrganizationRole.MANAGER,
    ]);

    // Step 1: Prevent non-OWNER managers from assigning OWNER privileges and resolve the target user by ID or email.
    if (caller.role !== OrganizationRole.OWNER && dto.role === OrganizationRole.OWNER) {
      throw new ForbiddenException('Only an organization OWNER can assign the OWNER role.');
    }

    if (!dto.userId && !dto.email) {
      throw new BadRequestException('Provide either userId or email to invite a team member.');
    }

    const targetUser = await this.prisma.user.findFirst({
      where: dto.userId ? { id: dto.userId } : { email: dto.email?.trim().toLowerCase() },
      select: { id: true, email: true, fullName: true, username: true, avatarUrl: true },
    });

    if (!targetUser) {
      throw new NotFoundException('Target user account was not found.');
    }

    // Step 2: Block duplicate active memberships; reactivate previously removed/inactive records or create a new member.
    const existing = await this.prisma.organizationMember.findUnique({
      where: {
        organizationId_userId: {
          organizationId: orgId,
          userId: targetUser.id,
        },
      },
    });

    if (existing && existing.status === OrganizationMemberStatus.ACTIVE) {
      throw new ConflictException('User is already an active member of this organization.');
    }

    const shareBps = dto.revenueShareBps ?? 0;

    if (existing) {
      const reactivated = await this.prisma.organizationMember.update({
        where: { id: existing.id },
        data: {
          role: dto.role,
          status: OrganizationMemberStatus.ACTIVE,
          revenueShareBps: shareBps,
          invitedEmail: dto.email?.trim().toLowerCase() || targetUser.email,
        },
      });
      return toJsonSafe(reactivated);
    }

    const created = await this.prisma.organizationMember.create({
      data: {
        organizationId: orgId,
        userId: targetUser.id,
        role: dto.role,
        status: OrganizationMemberStatus.ACTIVE,
        revenueShareBps: shareBps,
        invitedEmail: dto.email?.trim().toLowerCase() || targetUser.email,
      },
    });

    return toJsonSafe(created);
  }

  /**
   * Updates member role, status, or revenue distribution bps; guards against removing the sole OWNER.
   */
  async updateMember(
    orgId: string,
    callerId: string,
    memberId: string,
    dto: UpdateOrganizationMemberDto,
  ) {
    const caller = await this.requireMembership(orgId, callerId, [
      OrganizationRole.OWNER,
      OrganizationRole.MANAGER,
    ]);

    const target = await this.prisma.organizationMember.findUnique({
      where: { id: memberId },
    });

    if (!target || target.organizationId !== orgId) {
      throw new NotFoundException('Organization member not found');
    }

    // Step 1: Block managers from modifying OWNER accounts or promoting members to OWNER.
    if (caller.role !== OrganizationRole.OWNER) {
      if (target.role === OrganizationRole.OWNER || dto.role === OrganizationRole.OWNER) {
        throw new ForbiddenException('Only an organization OWNER can modify OWNER permissions.');
      }
    }

    // Step 2: Ensure the organization always retains at least one ACTIVE OWNER before demoting or removing an owner.
    const removingOrDemotingOwner =
      target.role === OrganizationRole.OWNER &&
      ((dto.role !== undefined && dto.role !== OrganizationRole.OWNER) ||
        dto.status === OrganizationMemberStatus.REMOVED);

    if (removingOrDemotingOwner) {
      const ownerCount = await this.prisma.organizationMember.count({
        where: {
          organizationId: orgId,
          role: OrganizationRole.OWNER,
          status: OrganizationMemberStatus.ACTIVE,
        },
      });
      if (ownerCount <= 1) {
        throw new BadRequestException(
          'Cannot remove or demote the sole active OWNER of an organization.',
        );
      }
    }

    const updated = await this.prisma.organizationMember.update({
      where: { id: memberId },
      data: {
        ...(dto.role !== undefined ? { role: dto.role } : {}),
        ...(dto.status !== undefined ? { status: dto.status } : {}),
        ...(dto.revenueShareBps !== undefined ? { revenueShareBps: dto.revenueShareBps } : {}),
      },
    });

    return toJsonSafe(updated);
  }

  /**
   * Computes live Agency metrics from persisted contracts, proposals, members, and timesheets.
   */
  async getOrganizationOverview(orgId: string, callerId: string) {
    const caller = await this.requireMembership(orgId, callerId);

    // Step 1: Fetch active members, agency contracts, submitted proposal count, and tracked time entries in parallel.
    const [members, contracts, proposalCount, timeEntries] = await Promise.all([
      this.prisma.organizationMember.findMany({
        where: { organizationId: orgId, status: OrganizationMemberStatus.ACTIVE },
        include: {
          user: { select: { id: true, fullName: true, avatarUrl: true, username: true } },
        },
      }),
      this.prisma.contract.findMany({
        where: {
          OR: [{ clientOrganizationId: orgId }, { freelancerOrganizationId: orgId }],
        },
        select: {
          id: true,
          title: true,
          status: true,
          agreedPriceMinor: true,
          milestones: {
            select: {
              amountMinor: true,
              status: true,
            },
          },
        },
      }),
      this.prisma.proposal.count({ where: { organizationId: orgId } }),
      this.prisma.timeEntry.findMany({
        where: {
          contract: {
            OR: [{ clientOrganizationId: orgId }, { freelancerOrganizationId: orgId }],
          },
        },
        select: { durationMinutes: true },
      }),
    ]);

    // Step 2: Aggregate BigInt contract value, settled milestone payouts, and tracked minutes for the overview summary.
    const totalContractValueMinor = contracts.reduce(
      (sum, c) => sum + c.agreedPriceMinor,
      0n,
    );
    const totalReleasedMinor = contracts.reduce(
      (sum, c) =>
        sum +
        c.milestones
          .filter((m) => m.status === 'SETTLED')
          .reduce((mSum, m) => mSum + m.amountMinor, 0n),
      0n,
    );
    const totalTrackedMinutes = timeEntries.reduce((sum, t) => sum + t.durationMinutes, 0);

    return toJsonSafe({
      organizationId: orgId,
      myRole: caller.role,
      activeMemberCount: members.length,
      activeContractCount: contracts.filter((c) => c.status === 'ACTIVE').length,
      totalContractCount: contracts.length,
      submittedProposalCount: proposalCount,
      totalContractValueMinor,
      totalReleasedMinor,
      totalTrackedMinutes,
      members,
      contracts: contracts.map(({ milestones: _milestones, ...rest }) => rest),
    });
  }
}
