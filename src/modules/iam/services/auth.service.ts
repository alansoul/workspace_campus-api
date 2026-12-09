import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { OrganizationMemberStatus, Prisma, WorkspaceMode } from '@prisma/client';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma.service.js';
import { PasswordService } from './password.service.js';
import { OtpService } from './otp.service.js';
import {
  RequestOtpDto,
  VerifyOtpDto,
  VerifyAndRegisterDto,
  LoginDto,
  SetPasswordDto,
  ResetPasswordDto,
  UpdateProfileDto,
  SwitchWorkspaceModeDto,
} from '../dto/auth.dto.js';

const ADMIN_CAPABLE_ROLES = new Set([
  'ADMIN',
  'CAMPUS_ADMIN',
  'SUPER_ADMIN',
  'SUPPORT_OPERATOR',
  'FINANCE_OPERATOR',
]);

type UserWithRelations = Prisma.UserGetPayload<{
  include: { university: true; password: true };
}>;

export interface DomainResolutionResult {
  allowed: boolean;
  isRegistered: boolean;
  domain?: string;
  isGmail?: boolean;
  isUniversity?: boolean;
  universityName?: string | null;
  university?: {
    id: string;
    name: string;
    shortCode: string;
  } | null;
  error?: string;
  accountExists?: boolean;
  hasPassword?: boolean;
  isUniversityAdmin?: boolean;
  accountRole?: string | null;
}

type SerializableAuthUser = {
  id: string;
  email: string;
  username?: string | null;
  fullName: string;
  avatarUrl?: string | null;
  branch?: string | null;
  role: string;
  activeWorkspaceMode?: WorkspaceMode | null;
  activeOrganizationId?: string | null;
  isClientEnabled?: boolean | null;
  isFreelancerEnabled?: boolean | null;
  isTwoFactorEnabled?: boolean | null;
  universityId?: string | null;
  university?: { name: string } | null;
  institutionalEmail?: string | null;
  isEmailVerified?: boolean | null;
};

@Injectable()
export class AuthService {
  private static readonly refreshGraceCache = new Map<
    string,
    {
      expiresAt: number;
      sessionPromise: Promise<{
        accessToken: string;
        refreshToken: string;
        sessionId: string;
      }>;
    }
  >();

  private static readonly consumedBridgeSessions = new Map<string, number>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
  ) {}

  private serializeAuthUser(user: SerializableAuthUser, activeEmail: string) {
    const isClientEnabled = user.isClientEnabled ?? true;
    const isFreelancerEnabled = user.isFreelancerEnabled ?? true;
    return {
      id: user.id,
      email: activeEmail,
      username: user.username ?? undefined,
      fullName: user.fullName,
      name: user.fullName,
      avatarUrl: user.avatarUrl ?? null,
      branch: user.branch || null,
      role: user.role,
      activeWorkspaceMode: user.activeWorkspaceMode ?? WorkspaceMode.FREELANCER,
      activeOrganizationId: user.activeOrganizationId ?? null,
      isClientEnabled,
      isFreelancerEnabled,
      isTwoFactorEnabled: user.isTwoFactorEnabled ?? false,
      capabilities: {
        isClientEnabled,
        isFreelancerEnabled,
        isAdminCapable: ADMIN_CAPABLE_ROLES.has(user.role),
      },
      universityId: user.universityId ?? null,
      universityName: user.university ? user.university.name : null,
      institutionalEmail: user.institutionalEmail ?? null,
      isEmailVerified: user.isEmailVerified ?? false,
      accountType: (user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL') as
        | 'INSTITUTIONAL'
        | 'INDIVIDUAL',
    };
  }

  /**
   * Helper to find user by EITHER primary email, linked institutional email, OR any linked Gmail alias
   */
  private async findUserByAnyEmail(email: string): Promise<UserWithRelations | null> {
    const normalized = email.toLowerCase().trim();
    if (typeof this.prisma.user?.findFirst === 'function') {
      try {
        return (await this.prisma.user.findFirst({
          where: {
            OR: [
              { email: normalized },
              { institutionalEmail: normalized },
              { linkedEmails: { some: { email: normalized } } },
            ],
          },
          include: { university: true, password: true },
        })) as UserWithRelations | null;
      } catch {
        // Fallback when running against test mocks or pre-migration schema without userLinkedEmail
        return (await this.prisma.user.findFirst({
          where: {
            OR: [{ email: normalized }, { institutionalEmail: normalized }],
          },
          include: { university: true, password: true },
        })) as UserWithRelations | null;
      }
    }
    if (typeof this.prisma.user?.findUnique === 'function') {
      return (await this.prisma.user.findUnique({
        where: { email: normalized },
        include: { university: true, password: true },
      })) as UserWithRelations | null;
    }
    return null;
  }

  /**
   * CORE DOMAIN LOGIC
   * Accepts either full email ("rohan@nancy.edu.in") or domain ("nancy.edu.in")
   */
  async resolveDomain(emailOrDomain: string): Promise<DomainResolutionResult> {
    const normalized = emailOrDomain.toLowerCase().trim();
    const domain = normalized.includes('@')
      ? normalized.split('@')[1]?.trim()
      : normalized;

    if (!domain || !domain.includes('.')) {
      return {
        allowed: false,
        isRegistered: false,
        error: 'INVALID_EMAIL',
      };
    }

    // RULE 1: Gmail = individual (never attach a default university)
    if (domain === 'gmail.com') {
      const accountInfo = normalized.includes('@')
        ? await this.getSafeAccountFlags(normalized, false)
        : undefined;
      return {
        allowed: true,
        isRegistered: true,
        domain,
        isGmail: true,
        isUniversity: false,
        universityName: null,
        university: null,
        ...accountInfo,
      };
    }

    // RULE 2: Registered campus domain
    const domainRecord = await this.prisma.universityDomain.findFirst({
      where: {
        domain: { equals: domain, mode: 'insensitive' },
        isVerified: true,
        university: { status: { not: 'SUSPENDED' } },
      },
      include: { university: true },
    });

    if (!domainRecord) {
      return {
        allowed: false,
        isRegistered: false,
        error: 'DOMAIN_UNREGISTERED',
        domain,
      };
    }

    const accountInfo = normalized.includes('@')
      ? await this.getSafeAccountFlags(normalized, true)
      : undefined;

    return {
      allowed: true,
      isRegistered: true,
      domain: domainRecord.domain,
      isGmail: false,
      isUniversity: true,
      universityName: domainRecord.university.name,
      university: {
        id: domainRecord.university.id,
        name: domainRecord.university.name,
        shortCode: domainRecord.university.shortCode,
      },
      ...accountInfo,
    };
  }

  private async getSafeAccountFlags(
    normalizedEmail: string,
    isUniversity: boolean,
  ) {
    // Select only identity/credential flags so domain resolution never queries unrelated columns or secrets.
    let existing: { id: string; role: string; password?: { id?: string } | null } | null = null;
    try {
      existing = await this.prisma.user.findFirst({
        where: {
          OR: [
            { email: normalizedEmail },
            { institutionalEmail: normalizedEmail },
            { linkedEmails: { some: { email: normalizedEmail } } },
          ],
        },
        select: {
          id: true,
          role: true,
          password: { select: { id: true } },
        },
      });
    } catch {
      existing = await this.prisma.user.findFirst({
        where: {
          OR: [
            { email: normalizedEmail },
            { institutionalEmail: normalizedEmail },
          ],
        },
        select: {
          id: true,
          role: true,
          password: { select: { id: true } },
        },
      });
    }
    return {
      accountExists: Boolean(existing),
      hasPassword: Boolean(existing?.password),
      isUniversityAdmin: Boolean(isUniversity && existing?.role === 'ADMIN'),
      accountRole: existing?.role ?? null,
    };
  }

  async issueNativeOtpChallenge(clientIp?: string) {
    const jti = crypto.randomUUID();
    const nonce = crypto.randomBytes(16).toString('hex');
    const difficulty = 3;
    const challengeToken = await this.jwtService.signAsync(
      {
        type: 'native-otp-challenge',
        jti,
        nonce,
        ip: clientIp || null,
      },
      { expiresIn: '2m' },
    );

    return { challengeToken, nonce, difficulty };
  }

  async verifyNativeOtpChallenge(
    challengeToken: string | undefined,
    solution: string | undefined,
    clientIp?: string,
  ): Promise<void> {
    if (!challengeToken || !solution || solution.length > 64) {
      throw new ForbiddenException(
        'Human verification failed. Please complete the verification check.',
      );
    }

    let payload: {
      type?: string;
      jti?: string;
      nonce?: string;
      ip?: string | null;
    };
    try {
      payload = await this.jwtService.verifyAsync(challengeToken);
    } catch {
      throw new ForbiddenException(
        'Security challenge expired. Please try again.',
      );
    }

    if (
      payload.type !== 'native-otp-challenge' ||
      !payload.jti ||
      !payload.nonce
    ) {
      throw new ForbiddenException('Invalid security challenge.');
    }

    if (payload.ip && clientIp && payload.ip !== clientIp) {
      throw new ForbiddenException('Client IP changed. Please try again.');
    }

    const digest = crypto
      .createHash('sha256')
      .update(`${payload.nonce}:${solution}`)
      .digest('hex');

    if (!digest.startsWith('000')) {
      throw new ForbiddenException('Invalid security challenge proof.');
    }

    const fresh = await this.otpService.consumeNativeChallenge(payload.jti);
    if (!fresh) {
      throw new ForbiddenException(
        'Security challenge already used. Please try again.',
      );
    }
  }

  async requestOtp(dto: RequestOtpDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const purpose = (dto.purpose || 'LOGIN').toUpperCase();

    const resolution = await this.resolveDomain(normalizedEmail);
    if (!resolution.allowed) {
      throw new BadRequestException(
        'Only @gmail.com or admin-registered campus domains are allowed.',
      );
    }

    const existingUser = await this.findUserByAnyEmail(normalizedEmail);

    // 1. RESET_PASSWORD always requires an existing account
    // 2. LOGIN requires an existing account for @gmail.com (university emails can auto-onboard)
    // (Tip: If you want university emails to ALSO require Sign Up first, remove `&& resolution.isGmail`)
    if (
      (purpose === 'RESET_PASSWORD' && !existingUser) ||
      (purpose === 'LOGIN' && !existingUser && resolution.isGmail)
    ) {
      throw new BadRequestException(
        'No account found with this email. Please sign up first.',
      );
    }

    if (existingUser && existingUser.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Your account has been deactivated or suspended.',
      );
    }

    // REGISTER: block finished accounts
    if (purpose === 'REGISTER') {
      if (existingUser?.password) {
        throw new ConflictException(
          'Account already exists. Please sign in instead.',
        );
      }
    }

    const otp = await this.otpService.generateAndSaveOtp(
      normalizedEmail,
      purpose,
    );

    const shouldExposeDevOtp =
      process.env.EXPOSE_DEV_OTP === 'true' &&
      process.env.NODE_ENV !== 'production';

    return {
      message: `Verification code sent to ${normalizedEmail}`,
      ...(shouldExposeDevOtp ? { devOtp: otp } : {}),
    };
  }

  async verifyOtp(dto: VerifyOtpDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();

    const resolution = await this.resolveDomain(normalizedEmail);
    if (!resolution.allowed) {
      throw new BadRequestException(
        'Only @gmail.com or admin-registered campus domains are allowed.',
      );
    }

    const isValidOtp = await this.otpService.verifyOtp(
      normalizedEmail,
      dto.otp,
    );
    if (!isValidOtp) {
      throw new BadRequestException('Invalid or expired verification code.');
    }

    const isUniversity = Boolean(
      resolution.isUniversity && resolution.university,
    );
    const targetUniversity = resolution.university; // null for gmail

    // Campus emails must resolve to a university; Gmail does not
    if (isUniversity && !targetUniversity) {
      throw new BadRequestException(
        'No active campus workspace found in system.',
      );
    }

    let user = await this.findUserByAnyEmail(normalizedEmail);

    // Block unregistered @gmail.com on Sign In; allow signup (fullName present) or verified university email
    if (!user) {
      if (!dto.fullName?.trim() && resolution.isGmail) {
        throw new BadRequestException(
          'No account found with this email. Please sign up first.',
        );
      }

      const emailPrefix = normalizedEmail.split('@')[0] || 'user';
      const defaultName =
        dto.fullName?.trim() ||
        emailPrefix
          .replace(/[._-]+/g, ' ')
          .replace(/\b\w/g, (char) => char.toUpperCase());

      const baseUsername =
        emailPrefix.replace(/[^a-z0-9_]/g, '') || 'user';
      let username = baseUsername;

      const existingUsername = await this.prisma.user.findUnique({
        where: { username },
      });
      if (existingUsername) {
        username = `${baseUsername}_${crypto.randomInt(100, 999)}`;
      }

      const createData: Prisma.UserUncheckedCreateInput = {
        email: normalizedEmail,
        username,
        fullName: defaultName,
        role: 'STUDENT',
        status: 'ACTIVE',
        isEmailVerified: true,
        universityId: targetUniversity ? targetUniversity.id : null,
      };

      user = (await this.prisma.user.create({
        data: createData,
        include: { university: true, password: true },
      })) as UserWithRelations;
    } else {
      if (user.status !== 'ACTIVE') {
        throw new UnauthorizedException(
          'Your account has been deactivated or suspended.',
        );
      }
      if (user.university && user.university.status !== 'ACTIVE') {
        throw new UnauthorizedException(
          'Your university workspace is currently suspended.',
        );
      }

      if (
        !user.isEmailVerified ||
        (dto.fullName && dto.fullName !== user.fullName)
      ) {
        user = (await this.prisma.user.update({
          where: { id: user.id },
          data: {
            isEmailVerified: true,
            ...(dto.fullName ? { fullName: dto.fullName.trim() } : {}),
          },
          include: { university: true, password: true },
        })) as UserWithRelations;
      }
    }

    if (!user) {
      throw new InternalServerErrorException('Failed to process user account.');
    }

    const hasPassword = Boolean(user.password);

    // First-time: force password setup
    if (!hasPassword) {
      await this.otpService.markPasswordSetupVerified(normalizedEmail);
      return {
        message: 'Email verified. Please create your password.',
        requiresPasswordSetup: true,
        user: this.serializeAuthUser(user, normalizedEmail),
      };
    }

    // Returning user with password: full login using the exact email they signed in with
    const { accessToken, refreshToken } = await this.issueAuthSession(
      user.id,
      normalizedEmail,
      user.role,
      user.universityId,
      user.fullName,
    );

    return {
      message: 'Authentication successful!',
      requiresPasswordSetup: false,
      accessToken,
      token: accessToken,
      refreshToken,
      user: this.serializeAuthUser(user, normalizedEmail),
    };
  }

  async setPassword(dto: SetPasswordDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();

    const user = await this.findUserByAnyEmail(normalizedEmail);

    if (!user) {
      throw new BadRequestException(
        'Account not found. Please verify your email with OTP first.',
      );
    }

    if (!user.isEmailVerified) {
      throw new BadRequestException(
        'Your email is not verified yet. Request a new OTP.',
      );
    }

    if (user.password) {
      throw new ConflictException(
        'Password already set. Please sign in directly.',
      );
    }

    const isAuthorized =
      await this.otpService.consumePasswordSetupVerified(normalizedEmail);
    if (!isAuthorized) {
      throw new UnauthorizedException(
        'Password setup session expired or unauthorized. Please verify your email with OTP first.',
      );
    }

    const passwordHash = await this.passwordService.hash(dto.password);

    await this.prisma.$transaction(async (tx) => {
      await tx.passwordCredential.create({
        data: { userId: user.id, passwordHash },
      });

      if (dto.fullName && dto.fullName.trim() !== '') {
        await tx.user.update({
          where: { id: user.id },
          data: { fullName: dto.fullName.trim() },
        });
      }
    });

    const refreshed = await this.prisma.user.findUnique({
      where: { id: user.id },
      include: { university: true },
    });

    if (!refreshed) {
      throw new InternalServerErrorException('Failed to finalize account.');
    }

    const { accessToken, refreshToken } = await this.issueAuthSession(
      refreshed.id,
      refreshed.email,
      refreshed.role,
      refreshed.universityId,
      refreshed.fullName,
    );

    return {
      message: 'Password created. Welcome to Northstar!',
      accessToken,
      token: accessToken,
      refreshToken,
      user: this.serializeAuthUser(refreshed, refreshed.email),
    };
  }

  private async ensureLinkedEmailsRecorded(
    db: any,
    userId: string,
    entries: Array<{ email?: string | null; kind?: string }>,
  ): Promise<void> {
    if (!db?.userLinkedEmail?.upsert) return;
    for (const entry of entries) {
      const normalized = entry.email?.toLowerCase().trim();
      if (!normalized || normalized.startsWith('merged+')) continue;
      const kind =
        entry.kind || (normalized.endsWith('@gmail.com') ? 'GMAIL' : 'INSTITUTIONAL');
      await db.userLinkedEmail
        .upsert({
          where: { email: normalized },
          create: { userId, email: normalized, kind, verified: true },
          update: { userId, kind, verified: true },
        })
        .catch(() => null);
    }
  }

  private async countAccountActivity(userId: string): Promise<number> {
    try {
      const u = await (this.prisma.user as any).findUnique({
        where: { id: userId },
        select: {
          _count: {
            select: {
              clientContracts: true,
              freelancerContracts: true,
              paymentsMade: true,
              payouts: true,
            },
          },
        },
      });
      const c = u?._count;
      if (!c) return 0;
      return (
        Number(c.clientContracts || 0) +
        Number(c.freelancerContracts || 0) +
        Number(c.paymentsMade || 0) +
        Number(c.payouts || 0)
      );
    } catch {
      return 0;
    }
  }

  async requestLinkCampus(userId: string, institutionalEmail: string) {
    const normalized = institutionalEmail.toLowerCase().trim();
    const domain = normalized.split('@')[1]?.trim();

    if (!domain || domain === 'gmail.com') {
      throw new BadRequestException(
        'Please enter your official university email address, not Gmail.',
      );
    }

    const resolution = await this.resolveDomain(normalized);
    if (!resolution.allowed || !resolution.university) {
      throw new BadRequestException(
        'This university domain is not registered by an administrator.',
      );
    }

    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        universityId: true,
        institutionalEmail: true,
      },
    });
    if (!me) throw new UnauthorizedException('User no longer exists.');

    if (me.universityId && me.institutionalEmail) {
      if (me.institutionalEmail.toLowerCase().trim() === normalized) {
        return {
          message: `${normalized} is already linked to this account.`,
          universityName: resolution.university.name,
          alreadyLinkedToSelf: true,
        };
      }
      throw new ConflictException(
        `A different university email (${me.institutionalEmail}) is already linked to this account. Unlink it in Settings first.`,
      );
    }

    // Security guarantee: the 6-digit OTP is sent EXCLUSIVELY to `normalized`'s university inbox.
    // Even if `normalized` already has an account on another Gmail/device, only the real inbox owner can verify it.
    let existingOwner: { id: string } | null = null;
    try {
      existingOwner = await this.prisma.user.findFirst({
        where: {
          OR: [
            { email: normalized },
            { institutionalEmail: normalized },
            { linkedEmails: { some: { email: normalized } } },
          ],
          NOT: { id: userId },
        },
        select: { id: true },
      });
    } catch {
      existingOwner = await this.prisma.user.findFirst({
        where: {
          OR: [{ email: normalized }, { institutionalEmail: normalized }],
          NOT: { id: userId },
        },
        select: { id: true },
      });
    }

    await this.otpService.generateAndSaveOtp(normalized, 'LINK_CAMPUS');

    return {
      message: existingOwner
        ? `Verification code sent to ${normalized}. Enter the 6-digit OTP from your university inbox to prove ownership and connect this Gmail account.`
        : `Verification code sent to ${normalized}`,
      universityName: resolution.university.name,
      ...(existingOwner ? { existingCampusAccountFound: true } : {}),
    };
  }

  async verifyLinkCampus(
    userId: string,
    institutionalEmail: string,
    otp: string,
  ) {
    const normalized = institutionalEmail.toLowerCase().trim();

    const resolution = await this.resolveDomain(normalized);
    if (!resolution.allowed || !resolution.university) {
      throw new BadRequestException('Campus domain not registered.');
    }

    const ok = await this.otpService.verifyOtp(normalized, otp);
    if (!ok) {
      throw new BadRequestException('Invalid or expired verification code.');
    }

    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { university: true },
    });
    if (!me) throw new UnauthorizedException('User no longer exists.');

    let existingOwner: UserWithRelations | null = null;
    try {
      existingOwner = (await this.prisma.user.findFirst({
        where: {
          OR: [
            { email: normalized },
            { institutionalEmail: normalized },
            { linkedEmails: { some: { email: normalized } } },
          ],
          NOT: { id: userId },
        },
        include: { university: true },
      })) as UserWithRelations | null;
    } catch {
      existingOwner = (await this.prisma.user.findFirst({
        where: {
          OR: [{ email: normalized }, { institutionalEmail: normalized }],
          NOT: { id: userId },
        },
        include: { university: true },
      })) as UserWithRelations | null;
    }

    // Standard first-time link
    if (!existingOwner) {
      const updated = await this.prisma.user.update({
        where: { id: userId },
        data: {
          institutionalEmail: normalized,
          universityId: resolution.university.id,
        },
        include: { university: true },
      });

      await this.ensureLinkedEmailsRecorded(this.prisma, updated.id, [
        { email: updated.email },
        { email: normalized, kind: 'INSTITUTIONAL' },
      ]);

      const { accessToken, refreshToken } = await this.issueAuthSession(
        updated.id,
        me.email,
        updated.role,
        updated.universityId,
        updated.fullName,
      );

      return {
        message: 'Campus email linked successfully!',
        accessToken,
        refreshToken,
        user: {
          ...this.serializeAuthUser(updated, me.email),
          institutionalEmail: updated.institutionalEmail ?? normalized,
          accountType: 'INSTITUTIONAL' as const,
        },
      };
    }

    // Ownership verified via campus inbox OTP: connect caller's Gmail alias to their unified campus account
    const meFinance = await this.countAccountActivity(me.id);
    const ownerFinance = await this.countAccountActivity(existingOwner.id);
    if (meFinance > 0 && ownerFinance > 0) {
      throw new ConflictException(
        'Both accounts have separate financial contracts or payments and cannot be merged automatically.',
      );
    }

    const meShouldLead =
      (ADMIN_CAPABLE_ROLES.has(me.role) && !ADMIN_CAPABLE_ROLES.has(existingOwner.role)) ||
      (meFinance > 0 && ownerFinance === 0);
    const targetUser = meShouldLead ? me : existingOwner;
    const sourceUser = meShouldLead ? existingOwner : me;

    const mergedUser = await this.prisma.$transaction(async (tx: any) => {
      // 1. Preserve all email aliases (both primary emails + campus email) on targetUser
      const existingSourceAliases: Array<{ email: string; kind: string }> =
        tx.userLinkedEmail?.findMany
          ? await tx.userLinkedEmail
              .findMany({
                where: { userId: sourceUser.id },
                select: { email: true, kind: true },
              })
              .catch(() => [])
          : [];

      const mergedMarkerEmail = `merged+${sourceUser.id.slice(0, 8)}+${sourceUser.email}`;
      const mergedUsername = `merged_${sourceUser.id.slice(0, 8)}_${crypto.randomInt(100, 999)}`;

      await tx.user.update({
        where: { id: sourceUser.id },
        data: {
          status: 'DEACTIVATED',
          institutionalEmail: null,
          email: mergedMarkerEmail,
          username: mergedUsername,
        },
      });

      if (tx.session?.updateMany) {
        await tx.session.updateMany({
          where: { userId: sourceUser.id },
          data: { isRevoked: true },
        });
      }

      if (tx.studentProfile?.findUnique) {
        const sourceProfile = await tx.studentProfile
          .findUnique({ where: { userId: sourceUser.id } })
          .catch(() => null);
        const targetProfile = await tx.studentProfile
          .findUnique({ where: { userId: targetUser.id } })
          .catch(() => null);
        if (sourceProfile && !targetProfile) {
          await tx.studentProfile
            .update({
              where: { id: sourceProfile.id },
              data: {
                userId: targetUser.id,
                universityId: resolution.university!.id,
              },
            })
            .catch(() => null);
        }
      }

      const updatedTarget = await tx.user.update({
        where: { id: targetUser.id },
        data: {
          institutionalEmail: normalized,
          universityId: resolution.university!.id,
          ...(ADMIN_CAPABLE_ROLES.has(sourceUser.role) &&
          !ADMIN_CAPABLE_ROLES.has(targetUser.role)
            ? { role: sourceUser.role }
            : {}),
          ...(!targetUser.avatarUrl && sourceUser.avatarUrl
            ? { avatarUrl: sourceUser.avatarUrl }
            : {}),
        },
        include: { university: true },
      });

      await this.ensureLinkedEmailsRecorded(tx, updatedTarget.id, [
        { email: targetUser.email },
        { email: sourceUser.email },
        { email: normalized, kind: 'INSTITUTIONAL' },
        ...existingSourceAliases,
      ]);

      return updatedTarget;
    });

    const activeLoginEmail = me.email;
    const { accessToken, refreshToken } = await this.issueAuthSession(
      mergedUser.id,
      activeLoginEmail,
      mergedUser.role,
      mergedUser.universityId,
      mergedUser.fullName,
    );

    return {
      message:
        'Campus email verified! This Gmail is now connected to your unified Northstar account.',
      mergedAccount: true,
      accessToken,
      refreshToken,
      user: {
        ...this.serializeAuthUser(mergedUser, activeLoginEmail),
        institutionalEmail: mergedUser.institutionalEmail ?? normalized,
        accountType: 'INSTITUTIONAL' as const,
      },
    };
  }

  async verifyAndRegister(dto: VerifyAndRegisterDto) {
    const resolution = await this.resolveDomain(dto.email);
    if (!resolution.allowed || !resolution.university) {
      throw new BadRequestException(
        'Domain not allowed or no active campus workspace found.',
      );
    }

    const isValidOtp = await this.otpService.verifyOtp(dto.email, dto.otp);
    if (!isValidOtp) {
      throw new BadRequestException('Invalid or expired code.');
    }

    const passwordHash = await this.passwordService.hash(dto.password);

    try {
      const user = await this.prisma.$transaction(async (tx) => {
        const created = await tx.user.create({
          data: {
            email: dto.email.toLowerCase(),
            username: dto.username.toLowerCase(),
            fullName: dto.fullName,
            branch: dto.branch,
            universityId: resolution.university!.id,
            role: 'STUDENT',
            status: 'ACTIVE',
            isEmailVerified: true,
          },
          include: { university: true, password: true },
        });
        await tx.passwordCredential.create({
          data: { userId: created.id, passwordHash },
        });
        return created;
      });

      const { accessToken, refreshToken } = await this.issueAuthSession(
        user.id,
        user.email,
        user.role,
        user.universityId,
        user.fullName,
      );

      return {
        message: 'Registration successful!',
        accessToken,
        token: accessToken,
        refreshToken,
        user: {
          ...this.serializeAuthUser(user, user.email),
          accountType: 'INSTITUTIONAL' as const,
        },
      };
    } catch (error) {
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email or username is already taken.');
      }
      throw error;
    }
  }

  async verifyOtpAndLogin(email: string, otp: string, fullName?: string) {
    return this.verifyOtp({ email, otp, fullName });
  }

  async login(dto: LoginDto, deviceInfo?: string, ipAddress?: string) {
    const normalizedEmail = dto.email.toLowerCase().trim();
    const user = await this.findUserByAnyEmail(normalizedEmail);

    if (!user || !user.password) {
      throw new UnauthorizedException(
        'Invalid credentials (No password set yet). Use OTP to sign in.',
      );
    }

    if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Your account has been deactivated or suspended.',
      );
    }
    if (user.university && user.university.status !== 'ACTIVE') {
      throw new UnauthorizedException(
        'Your university workspace is currently suspended.',
      );
    }

    const isMatch = await this.passwordService.verify(
      user.password.passwordHash,
      dto.password,
    );
    if (!isMatch) {
      throw new UnauthorizedException('Invalid credentials');
    }

    const { accessToken, refreshToken } = await this.issueAuthSession(
      user.id,
      normalizedEmail,
      user.role,
      user.universityId,
      user.fullName,
      deviceInfo,
      ipAddress,
    );

    return {
      accessToken,
      token: accessToken,
      refreshToken,
      user: this.serializeAuthUser(user, normalizedEmail),
    };
  }

  async getProfile(userId: string, sessionEmail?: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        username: true,
        fullName: true,
        avatarUrl: true,
        bio: true,
        phone: true,
        branch: true,
        batch: true,
        rollNumber: true,
        semester: true,
        section: true,
        cgpa: true,
        skills: true,
        githubUrl: true,
        linkedinUrl: true,
        role: true,
        activeWorkspaceMode: true,
        activeOrganizationId: true,
        isClientEnabled: true,
        isFreelancerEnabled: true,
        isTwoFactorEnabled: true,
        universityId: true,
        institutionalEmail: true,
        isEmailVerified: true,
        university: { select: { id: true, name: true, shortCode: true } },
      },
    });

    if (!user) throw new UnauthorizedException('User no longer exists.');

    let linkedEmails: Array<{ id: string; email: string; kind: string; createdAt: Date }> = [];
    try {
      const repo = (this.prisma as any).userLinkedEmail;
      if (repo?.findMany) {
        linkedEmails = await repo.findMany({
          where: { userId },
          select: { id: true, email: true, kind: true, createdAt: true },
          orderBy: { createdAt: 'asc' },
        });
      }
    } catch {
      linkedEmails = [];
    }

    // Preserve the email used for the current login session (primary, campus, or linked Gmail alias).
    const activeLoginEmail =
      sessionEmail &&
      (sessionEmail === user.email ||
        sessionEmail === user.institutionalEmail ||
        linkedEmails.some((le) => le.email === sessionEmail))
        ? sessionEmail
        : user.email;

    return {
      ...this.serializeAuthUser(user, activeLoginEmail),
      primaryEmail: user.email,
      linkedEmails,
      bio: user.bio,
      phone: user.phone,
      batch: user.batch,
      rollNumber: user.rollNumber,
      semester: user.semester,
      section: user.section,
      cgpa: user.cgpa,
      skills: user.skills,
      githubUrl: user.githubUrl,
      linkedinUrl: user.linkedinUrl,
    };
  }

  async updateProfile(
  userId: string,
  dto: UpdateProfileDto,
  sessionEmail?: string,
) {
  const data: Prisma.UserUpdateInput = {
    ...(dto.fullName !== undefined && {
      fullName: dto.fullName.trim(),
    }),

    ...(dto.bio !== undefined && {
      bio: dto.bio?.trim() || null,
    }),

    ...(dto.phone !== undefined && {
      phone: dto.phone?.trim() || null,
    }),

    ...(dto.skills !== undefined && {
      skills: [
        ...new Set(
          dto.skills
            .map((skill) => skill.trim())
            .filter(Boolean),
        ),
      ],
    }),

    ...(dto.githubUrl !== undefined && {
      githubUrl: dto.githubUrl?.trim() || null,
    }),

    ...(dto.linkedinUrl !== undefined && {
      linkedinUrl: dto.linkedinUrl?.trim() || null,
    }),

    ...(dto.branch !== undefined && {
      branch: dto.branch?.trim() || null,
    }),

    ...(dto.semester !== undefined && {
      semester: dto.semester,
    }),

    ...(dto.section !== undefined && {
      section: dto.section?.trim() || null,
    }),

    ...(dto.rollNumber !== undefined && {
      rollNumber: dto.rollNumber?.trim() || null,
    }),

    ...(dto.cgpa !== undefined && {
      cgpa: dto.cgpa,
    }),
  };

  if (Object.keys(data).length === 0) {
    throw new BadRequestException('No profile fields provided.');
  }

  if (dto.fullName !== undefined && !dto.fullName.trim()) {
    throw new BadRequestException('Full name cannot be empty.');
  }

  await this.prisma.user.update({
    where: { id: userId },
    data,
  });

  // Return the updated profile using the same response structure as GET /me.
  return this.getProfile(userId, sessionEmail);
}

  async unlinkCampus(userId: string) {
    const existing = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { institutionalEmail: true },
    });

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        universityId: null,
        institutionalEmail: null,
      },
      include: { university: true },
    });

    if (existing?.institutionalEmail && (this.prisma as any).userLinkedEmail?.deleteMany) {
      await (this.prisma as any).userLinkedEmail
        .deleteMany({
          where: {
            userId,
            email: existing.institutionalEmail.toLowerCase().trim(),
          },
        })
        .catch(() => null);
    }

    const { accessToken, refreshToken } = await this.issueAuthSession(
      updated.id,
      updated.email,
      updated.role,
      null,
      updated.fullName,
    );

    return {
      message: 'Campus email unlinked successfully.',
      accessToken,
      refreshToken,
      user: {
        ...this.serializeAuthUser(updated, updated.email),
        universityId: null,
        universityName: null,
        institutionalEmail: null,
        accountType: 'INDIVIDUAL' as const,
      },
    };
  }

  async listLinkedEmails(userId: string) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        email: true,
        institutionalEmail: true,
      },
    });
    if (!user) throw new UnauthorizedException('User no longer exists.');

    const repo = (this.prisma as any).userLinkedEmail;
    const rows: Array<{ id: string; email: string; kind: string; verified: boolean; createdAt: Date }> =
      repo?.findMany
        ? await repo
            .findMany({
              where: { userId },
              select: { id: true, email: true, kind: true, verified: true, createdAt: true },
              orderBy: { createdAt: 'asc' },
            })
            .catch(() => [])
        : [];

    return {
      primaryEmail: user.email,
      institutionalEmail: user.institutionalEmail ?? null,
      linkedEmails: rows,
    };
  }

  async requestAddLinkedEmail(userId: string, rawEmail: string) {
    const normalized = rawEmail.toLowerCase().trim();
    const resolution = await this.resolveDomain(normalized);
    if (!resolution.allowed) {
      throw new BadRequestException(
        'Only @gmail.com or admin-registered university emails can be linked.',
      );
    }
    if (resolution.isUniversity) {
      return this.requestLinkCampus(userId, normalized);
    }

    const existingOwner = await this.findUserByAnyEmail(normalized);
    if (existingOwner && existingOwner.id === userId) {
      return {
        message: `${normalized} is already connected to your account.`,
        alreadyLinkedToSelf: true,
      };
    }

    if (existingOwner) {
      const ownerFinance = await this.countAccountActivity(existingOwner.id);
      if (
        existingOwner.institutionalEmail ||
        ADMIN_CAPABLE_ROLES.has(existingOwner.role) ||
        ownerFinance > 0
      ) {
        throw new ConflictException(
          'This Gmail address is already linked to another active Northstar campus or financial account.',
        );
      }
    }

    await this.otpService.generateAndSaveOtp(normalized, 'LINK_GMAIL');
    return {
      message: `Verification code sent to ${normalized}. Enter the 6-digit OTP to add this Gmail to your account.`,
    };
  }

  async verifyAddLinkedEmail(userId: string, rawEmail: string, otp: string) {
    const normalized = rawEmail.toLowerCase().trim();
    const resolution = await this.resolveDomain(normalized);
    if (!resolution.allowed) {
      throw new BadRequestException('Invalid email domain.');
    }
    if (resolution.isUniversity) {
      return this.verifyLinkCampus(userId, normalized, otp);
    }

    const ok = await this.otpService.verifyOtp(normalized, otp);
    if (!ok) {
      throw new BadRequestException('Invalid or expired verification code.');
    }

    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, institutionalEmail: true },
    });
    if (!me) throw new UnauthorizedException('User no longer exists.');

    const existingOwner = await this.findUserByAnyEmail(normalized);
    if (existingOwner && existingOwner.id !== userId) {
      const ownerFinance = await this.countAccountActivity(existingOwner.id);
      if (
        existingOwner.institutionalEmail ||
        ADMIN_CAPABLE_ROLES.has(existingOwner.role) ||
        ownerFinance > 0
      ) {
        throw new ConflictException(
          'This Gmail address is already linked to another active Northstar account.',
        );
      }

      await this.prisma.$transaction(async (tx: any) => {
        const marker = `merged+${existingOwner.id.slice(0, 8)}+${existingOwner.email}`;
        await tx.user.update({
          where: { id: existingOwner.id },
          data: {
            status: 'DEACTIVATED',
            email: marker,
            username: `merged_${existingOwner.id.slice(0, 8)}_${crypto.randomInt(100, 999)}`,
          },
        });
        if (tx.session?.updateMany) {
          await tx.session.updateMany({
            where: { userId: existingOwner.id },
            data: { isRevoked: true },
          });
        }
        await this.ensureLinkedEmailsRecorded(tx, me.id, [
          { email: me.email },
          { email: normalized, kind: 'GMAIL' },
        ]);
      });
    } else {
      await this.ensureLinkedEmailsRecorded(this.prisma, me.id, [
        { email: me.email },
        { email: normalized, kind: 'GMAIL' },
      ]);
    }

    return {
      message: `${normalized} connected! You can now sign in with this Gmail across Web, Mobile, and Desktop.`,
      ...(await this.listLinkedEmails(userId)),
    };
  }

  async removeLinkedEmail(userId: string, emailId: string) {
    const me = await this.prisma.user.findUnique({
      where: { id: userId },
      select: { id: true, email: true, institutionalEmail: true },
    });
    if (!me) throw new UnauthorizedException('User no longer exists.');

    const repo = (this.prisma as any).userLinkedEmail;
    const record = await repo?.findUnique?.({ where: { id: emailId } });
    if (!record || record.userId !== userId) {
      throw new NotFoundException('Linked email not found.');
    }
    if (
      record.email === me.email ||
      (me.institutionalEmail && record.email === me.institutionalEmail)
    ) {
      throw new BadRequestException(
        'Cannot remove your primary login email or active university email from linked aliases.',
      );
    }

    await repo.delete({ where: { id: emailId } });
    return {
      message: `Removed ${record.email} from linked sign-in emails.`,
      ...(await this.listLinkedEmails(userId)),
    };
  }

  async resetPassword(dto: ResetPasswordDto) {
    const normalizedEmail = dto.email.toLowerCase().trim();

    const user = await this.findUserByAnyEmail(normalizedEmail);

    if (!user) {
      throw new BadRequestException('Account not found.');
    }

    const isValidOtp = await this.otpService.verifyOtp(
      normalizedEmail,
      dto.otp,
    );
    if (!isValidOtp) {
      throw new BadRequestException('Invalid or expired verification code.');
    }

    const passwordHash = await this.passwordService.hash(dto.newPassword);

    await this.prisma.$transaction(async (tx) => {
      if (user.password) {
        await tx.passwordCredential.update({
          where: { userId: user.id },
          data: { passwordHash },
        });
      } else {
        await tx.passwordCredential.create({
          data: { userId: user.id, passwordHash },
        });
      }
    });

    const { accessToken, refreshToken } = await this.issueAuthSession(
      user.id,
      user.email,
      user.role,
      user.universityId || null,
      user.fullName,
    );

    return {
      message: 'Password reset successfully!',
      accessToken,
      token: accessToken,
      refreshToken,
      user: this.serializeAuthUser(user, user.email),
    };
  }

  async handleGoogleOAuthLogin(profile: {
    email?: string;
    fullName: string;
    avatarUrl?: string | null;
  }) {
    if (!profile.email) {
      throw new BadRequestException('Google account did not provide an email.');
    }

    const normalizedEmail = profile.email.toLowerCase().trim();
    const resolution = await this.resolveDomain(normalizedEmail);

    if (!resolution.allowed) {
      throw new UnauthorizedException(
        'Only @gmail.com or admin-registered university Google accounts are allowed.',
      );
    }

    let user: any = await this.findUserByAnyEmail(normalizedEmail);

    if (!user) {
      const baseUsername =
        normalizedEmail.split('@')[0].replace(/[^a-z0-9_]/g, '') || 'user';
      let username = baseUsername;

      const taken = await this.prisma.user.findUnique({ where: { username } });
      if (taken) {
        username = `${baseUsername}_${crypto.randomInt(100, 999)}`;
      }

      user = await this.prisma.user.create({
        data: {
          email: normalizedEmail,
          username,
          fullName: profile.fullName,
          avatarUrl: profile.avatarUrl ?? null,
          role: 'STUDENT',
          status: 'ACTIVE',
          isEmailVerified: true,
          universityId: resolution.university ? resolution.university.id : null,
        },
        include: { university: true },
      });
    } else if (user.status !== 'ACTIVE') {
      throw new UnauthorizedException('Your account has been suspended.');
    }

    const activeLoginEmail = normalizedEmail;
    const { accessToken, refreshToken, sessionId } = await this.issueAuthSession(
      user.id,
      activeLoginEmail,
      user.role,
      user.universityId,
      user.fullName,
      'Google OAuth Web/App',
    );

    const bridgeCode = sessionId
      ? await this.jwtService.signAsync(
          {
            type: 'google-cookie-bridge',
            sub: user.id,
            sid: sessionId,
            email: activeLoginEmail,
            role: user.role,
            universityId: user.universityId || null,
            fullName: user.fullName,
          },
          { expiresIn: '2m' },
        )
      : null;

    return {
      accessToken,
      refreshToken,
      bridgeCode,
      user: this.serializeAuthUser(user, activeLoginEmail),
    };
  }

  /**
   * Exchanges a short-lived Google OAuth bridge code server-to-server from Vercel's /api/auth/callback
   * so first-party HttpOnly `token` + `refresh_token` cookies are issued without exposing `refreshToken` in URLs.
   */
  async exchangeGoogleBridgeCode(
    code: string,
    deviceInfo?: string,
    ipAddress?: string,
  ): Promise<{ accessToken: string; refreshToken: string }> {
    if (!code) {
      throw new UnauthorizedException('OAuth bridge code is required.');
    }
    let payload: {
      type?: string;
      sub?: string;
      sid?: string;
      email?: string;
      role?: string;
      universityId?: string | null;
      fullName?: string;
    };
    try {
      payload = await this.jwtService.verifyAsync(code);
    } catch {
      throw new UnauthorizedException('Expired or invalid OAuth bridge code.');
    }

    if (payload.type !== 'google-cookie-bridge' || !payload.sub || !payload.sid) {
      throw new UnauthorizedException('Invalid OAuth bridge payload.');
    }

    const now = Date.now();
    for (const [k, exp] of AuthService.consumedBridgeSessions.entries()) {
      if (exp <= now) AuthService.consumedBridgeSessions.delete(k);
    }
    if (AuthService.consumedBridgeSessions.has(payload.sid)) {
      throw new UnauthorizedException('OAuth bridge code has already been redeemed.');
    }
    AuthService.consumedBridgeSessions.set(payload.sid, now + 3 * 60_000);

    const session = await this.prisma.session.findUnique({
      where: { id: payload.sid },
      include: {
        user: {
          select: {
            id: true,
            email: true,
            role: true,
            universityId: true,
            fullName: true,
            status: true,
          },
        },
      },
    });

    if (
      !session ||
      session.userId !== payload.sub ||
      session.isRevoked ||
      session.expiresAt < new Date() ||
      session.user.status !== 'ACTIVE'
    ) {
      throw new UnauthorizedException('OAuth session is no longer active.');
    }

    await this.prisma.session.update({
      where: { id: session.id },
      data: { isRevoked: true },
    });

    const rotated = await this.createSession(
      session.user.id,
      session.user.email,
      session.user.role,
      session.user.universityId,
      session.user.fullName,
      deviceInfo || 'Google OAuth Web Bridge',
      ipAddress,
    );
    return {
      accessToken: rotated.accessToken,
      refreshToken: rotated.refreshToken,
    };
  }

  private signToken(
    userId: string,
    email: string,
    role: string,
    universityId: string | null | undefined,
    fullName: string,
  ) {
    return this.jwtService.signAsync({
      sub: userId,
      email,
      role,
      universityId: universityId || null,
      fullName,
    });
  }

  private async issueAuthSession(
    userId: string,
    email: string,
    role: string,
    universityId: string | null | undefined,
    fullName: string,
    deviceInfo?: string,
    ipAddress?: string,
  ): Promise<{ accessToken: string; refreshToken: string | null; sessionId: string | null }> {
    const sessionDelegate = (this.prisma as { session?: { create?: unknown } } | undefined)
      ?.session;
    if (typeof sessionDelegate?.create === 'function') {
      return this.createSession(
        userId,
        email,
        role,
        universityId,
        fullName,
        deviceInfo,
        ipAddress,
      );
    }

    const accessToken = await this.signToken(
      userId,
      email,
      role,
      universityId,
      fullName,
    );
    return { accessToken, refreshToken: null, sessionId: null };
  }

  /**
   * Generates a short-lived 15-minute Access Token bound to the database Session ID (`sid`)
   * and a secure random Refresh Token stored hashed in `Session`.
   */
  async createSession(
    userId: string,
    email: string,
    role: string,
    universityId: string | null | undefined,
    fullName: string,
    deviceInfo?: string,
    ipAddress?: string,
  ) {
    // 1. Cryptographically secure 64-character random refresh token
    const refreshToken = crypto.randomBytes(32).toString('hex');
    const refreshTokenHash = crypto
      .createHash('sha256')
      .update(refreshToken)
      .digest('hex');

    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000); // 7 days

    // 2. Persist session first so access token includes immutable `sid`
    const session = await this.prisma.session.create({
      data: {
        userId,
        refreshTokenHash,
        deviceInfo: deviceInfo || 'Unknown Client',
        ipAddress: ipAddress || 'Unknown IP',
        expiresAt,
        isRevoked: false,
      },
    });

    // 3. Ergonomic Access Token (24h default) bound to DB Session ID (`sid`) so instant revocation
    // remains active on every request via JwtAuthGuard while preventing abrupt 15-minute edge logouts.
    const accessExpiresIn = (process.env.JWT_ACCESS_EXPIRES_IN || '24h') as '24h';
    const accessToken = await this.jwtService.signAsync(
      {
        sub: userId,
        email,
        role,
        universityId: universityId || null,
        fullName,
        sid: session.id,
      },
      { expiresIn: accessExpiresIn },
    );

    return {
      accessToken,
      refreshToken,
      sessionId: session.id,
    };
  }

  /**
   * Validates the refresh token, coalesces simultaneous multi-tab refreshes within a 15s grace
   * window, detects true token reuse after the grace period, and issues rotated tokens.
   */
  async rotateRefreshToken(
    rawRefreshToken: string,
    deviceInfo?: string,
    ipAddress?: string,
  ) {
    if (!rawRefreshToken) {
      throw new UnauthorizedException('Refresh token is required');
    }

    const incomingHash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    const now = Date.now();
    for (const [hashKey, entry] of AuthService.refreshGraceCache.entries()) {
      if (entry.expiresAt <= now) {
        AuthService.refreshGraceCache.delete(hashKey);
      }
    }

    const cached = AuthService.refreshGraceCache.get(incomingHash);
    if (cached && cached.expiresAt > now) {
      return cached.sessionPromise;
    }

    const sessionPromise = (async () => {
      const existingSession = await this.prisma.session.findUnique({
        where: { refreshTokenHash: incomingHash },
        include: {
          user: {
            select: {
              id: true,
              email: true,
              role: true,
              universityId: true,
              fullName: true,
            },
          },
        },
      });

      if (!existingSession) {
        throw new UnauthorizedException('Invalid or expired refresh session');
      }

      if (existingSession.isRevoked || existingSession.expiresAt < new Date()) {
        // Security Incident: Only triggered outside the 15s multi-tab grace window
        await this.prisma.session.updateMany({
          where: { userId: existingSession.userId },
          data: { isRevoked: true },
        });
        throw new UnauthorizedException('Session revoked due to token reuse detection');
      }

      await this.prisma.session.update({
        where: { id: existingSession.id },
        data: { isRevoked: true },
      });

      return this.createSession(
        existingSession.user.id,
        existingSession.user.email,
        existingSession.user.role,
        existingSession.user.universityId,
        existingSession.user.fullName,
        deviceInfo,
        ipAddress,
      );
    })();

    AuthService.refreshGraceCache.set(incomingHash, {
      expiresAt: now + 15_000,
      sessionPromise,
    });

    try {
      return await sessionPromise;
    } catch (err) {
      AuthService.refreshGraceCache.delete(incomingHash);
      throw err;
    }
  }

  /**
   * Explicitly revokes a specific session upon user logout.
   */
  async revokeSession(rawRefreshToken: string) {
    if (!rawRefreshToken) return;

    const hash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    await this.prisma.session.updateMany({
      where: { refreshTokenHash: hash },
      data: { isRevoked: true },
    });
  }

  /**
   * Revokes all active sessions across all devices for an account.
   */
  async revokeAllUserSessions(userId: string) {
    await this.prisma.session.updateMany({
      where: { userId },
      data: { isRevoked: true },
    });
  }

  /**
   * Switches a single user account between CLIENT, FREELANCER, AGENCY, and verified ADMIN modes.
   */
  async switchWorkspaceMode(userId: string, dto: SwitchWorkspaceModeDto) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      select: {
        id: true,
        role: true,
        isClientEnabled: true,
        isFreelancerEnabled: true,
        activeOrganizationId: true,
      },
    });

    if (!user) {
      throw new UnauthorizedException('User no longer exists.');
    }

    if (dto.mode === WorkspaceMode.ADMIN && !ADMIN_CAPABLE_ROLES.has(user.role)) {
      throw new ForbiddenException(
        'Admin workspace requires verified administrator privileges.',
      );
    }

    if (dto.mode === WorkspaceMode.CLIENT && !user.isClientEnabled) {
      throw new ForbiddenException('Client workspace mode is disabled for this account.');
    }

    if (dto.mode === WorkspaceMode.FREELANCER && !user.isFreelancerEnabled) {
      throw new ForbiddenException('Freelancer workspace mode is disabled for this account.');
    }

    let nextOrganizationId = user.activeOrganizationId ?? null;
    if (dto.mode === WorkspaceMode.AGENCY || dto.organizationId) {
      let targetOrganizationId = dto.organizationId ?? user.activeOrganizationId;
      if (!targetOrganizationId && typeof this.prisma.organizationMember?.findFirst === 'function') {
        const firstMembership = await this.prisma.organizationMember.findFirst({
          where: { userId, status: OrganizationMemberStatus.ACTIVE },
          orderBy: { joinedAt: 'asc' },
          select: { organizationId: true },
        });
        targetOrganizationId = firstMembership?.organizationId ?? null;
      }
      if (!targetOrganizationId) {
        throw new ForbiddenException(
          'Select an active agency organization before entering Agency workspace.',
        );
      }

      const membership = await this.prisma.organizationMember.findFirst({
        where: {
          organizationId: targetOrganizationId,
          userId,
          status: OrganizationMemberStatus.ACTIVE,
        },
        select: { id: true, organizationId: true },
      });

      if (!membership) {
        throw new ForbiddenException(
          'Access denied: you must be an active member of this organization.',
        );
      }
      nextOrganizationId = membership.organizationId;
    }

    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        activeWorkspaceMode: dto.mode,
        activeOrganizationId: nextOrganizationId,
      },
      select: {
        id: true,
        activeWorkspaceMode: true,
        activeOrganizationId: true,
        isClientEnabled: true,
        isFreelancerEnabled: true,
      },
    });

    return {
      activeWorkspaceMode: updated.activeWorkspaceMode,
      activeOrganizationId: updated.activeOrganizationId ?? null,
      capabilities: {
        isClientEnabled: updated.isClientEnabled,
        isFreelancerEnabled: updated.isFreelancerEnabled,
        isAdminCapable: ADMIN_CAPABLE_ROLES.has(user.role),
      },
    };
  }

  /**
   * Lists non-sensitive session metadata for security device management.
   */
  async listUserSessions(userId: string) {
    return this.prisma.session.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 25,
      select: {
        id: true,
        deviceInfo: true,
        ipAddress: true,
        isRevoked: true,
        expiresAt: true,
        createdAt: true,
      },
    });
  }

  /**
   * Revokes a single session owned by the authenticated user.
   */
  async revokeUserSessionById(userId: string, sessionId: string) {
    const existing = await this.prisma.session.findUnique({
      where: { id: sessionId },
      select: { id: true, userId: true, isRevoked: true },
    });

    if (!existing || existing.userId !== userId) {
      throw new NotFoundException('Session not found');
    }

    if (!existing.isRevoked) {
      await this.prisma.session.update({
        where: { id: sessionId },
        data: { isRevoked: true },
      });
    }

    return { revoked: true, sessionId };
  }
}