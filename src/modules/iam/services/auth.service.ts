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

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
  ) {}

  /**
   * Helper to find user by EITHER primary email OR linked institutional email
   */
  private async findUserByAnyEmail(email: string): Promise<UserWithRelations | null> {
    return this.prisma.user.findFirst({
      where: {
        OR: [
          { email: email },
          { institutionalEmail: email } // 🔧 UPDATED: Removed 'as any' since Prisma types are generated
        ]
      },
      include: { university: true, password: true },
    }) as Promise<UserWithRelations | null>;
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
    const existing = await this.findUserByAnyEmail(normalizedEmail);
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
        user: {
          id: user.id,
          email: normalizedEmail,
          username: user.username,
          fullName: user.fullName,
          role: user.role,
          universityId: user.universityId,
          universityName: user.university ? user.university.name : null,
          institutionalEmail: user.institutionalEmail ?? null,
          isEmailVerified: user.isEmailVerified,
          accountType: user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
        },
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
      user: {
        id: user.id,
        email: normalizedEmail,
        username: user.username,
        fullName: user.fullName,
        branch: user.branch || null,
        role: user.role,
        universityId: user.universityId,
        universityName: user.university ? user.university.name : null,
        institutionalEmail: user.institutionalEmail ?? null,
        isEmailVerified: user.isEmailVerified,
        accountType: user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
      },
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
      user: {
        id: refreshed.id,
        email: refreshed.email,
        username: refreshed.username,
        fullName: refreshed.fullName,
        branch: refreshed.branch || null,
        role: refreshed.role,
        universityId: refreshed.universityId,
        universityName: refreshed.university ? refreshed.university.name : null,
        institutionalEmail: refreshed.institutionalEmail ?? null, // 🔧 UPDATED: Removed '(refreshed as any)'
        isEmailVerified: refreshed.isEmailVerified,
        accountType: refreshed.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
      },
    };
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

    const me = await this.prisma.user.findUnique({ where: { id: userId } });
    if (!me) throw new UnauthorizedException('User no longer exists.');

    // 🔧 UPDATED: Safely checked `me.institutionalEmail` directly without `as any`
    if (me.universityId && me.institutionalEmail) {
      throw new ConflictException(
        'A university email is already linked to this account.',
      );
    }

    const taken = await this.prisma.user.findFirst({
      where: {
        // 🔧 UPDATED: Removed `as any` from the OR clause since Prisma now correctly knows this field
        OR: [{ email: normalized }, { institutionalEmail: normalized }],
        NOT: { id: userId },
      },
    });

    if (taken) {
      throw new ConflictException(
        'This university email is already registered to another account.',
      );
    }

    await this.otpService.generateAndSaveOtp(normalized, 'LINK_CAMPUS');

    return {
      message: `Verification code sent to ${normalized}`,
      universityName: resolution.university.name,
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

    const updated = await this.prisma.user.update({
      where: { id: userId },
      // 🔧 UPDATED: Removed `as any` from data payload
      data: {
        institutionalEmail: normalized,
        universityId: resolution.university.id,
      },
      include: { university: true },
    });

    const { accessToken, refreshToken } = await this.issueAuthSession(
      updated.id,
      updated.email,
      updated.role,
      updated.universityId,
      updated.fullName,
    );

    return {
      message: 'Campus email linked successfully!',
      accessToken,
      refreshToken,
      user: {
        id: updated.id,
        email: updated.email,
        username: updated.username,
        fullName: updated.fullName,
        branch: updated.branch || null,
        role: updated.role,
        universityId: updated.universityId,
        universityName: updated.university?.name ?? null,
        institutionalEmail: updated.institutionalEmail ?? normalized, // 🔧 UPDATED: Removed '(updated as any)'
        isEmailVerified: updated.isEmailVerified,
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
          id: user.id,
          email: user.email,
          username: user.username,
          fullName: user.fullName,
          branch: user.branch || null,
          role: user.role,
          universityId: user.universityId,
          universityName: user.university ? user.university.name : null,
          institutionalEmail: user.institutionalEmail ?? null, // 🔧 UPDATED: Consistent typing added
          isEmailVerified: user.isEmailVerified,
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
      user: {
        id: user.id,
        email: normalizedEmail,
        username: user.username,
        fullName: user.fullName,
        branch: user.branch || null,
        role: user.role,
        universityId: user.universityId,
        universityName: user.university ? user.university.name : null,
        institutionalEmail: user.institutionalEmail ?? null,
        isEmailVerified: user.isEmailVerified,
        accountType: user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
      },
    };
  }

  async getProfile(userId: string, sessionEmail?: string) {
  const user = await this.prisma.user.findUnique({
    where: { id: userId },
    include: {
      university: { select: { id: true, name: true, shortCode: true } },
    },
  });

  if (!user) throw new UnauthorizedException('User no longer exists.');

  // Preserve the email used for the current login session.
  const activeLoginEmail =
    sessionEmail &&
    (sessionEmail === user.email || sessionEmail === user.institutionalEmail)
      ? sessionEmail
      : user.email;

  return {
    id: user.id,
    email: activeLoginEmail,
    primaryEmail: user.email,
    username: user.username,

    // Basic profile
    fullName: user.fullName,
    name: user.fullName,
    avatarUrl: user.avatarUrl,
    bio: user.bio,
    phone: user.phone,

    // Academic information
    branch: user.branch || null,
    batch: user.batch,
    rollNumber: user.rollNumber,
    semester: user.semester,
    section: user.section,
    cgpa: user.cgpa,

    // Professional information
    skills: user.skills,
    githubUrl: user.githubUrl,
    linkedinUrl: user.linkedinUrl,

    // Institution and account information
    role: user.role,
    activeWorkspaceMode: user.activeWorkspaceMode ?? WorkspaceMode.FREELANCER,
    activeOrganizationId: user.activeOrganizationId ?? null,
    isClientEnabled: user.isClientEnabled ?? true,
    isFreelancerEnabled: user.isFreelancerEnabled ?? true,
    isTwoFactorEnabled: user.isTwoFactorEnabled ?? false,
    capabilities: {
      isClientEnabled: user.isClientEnabled ?? true,
      isFreelancerEnabled: user.isFreelancerEnabled ?? true,
      isAdminCapable: ADMIN_CAPABLE_ROLES.has(user.role),
    },
    universityId: user.universityId,
    universityName: user.university?.name ?? null,
    institutionalEmail: user.institutionalEmail ?? null,
    isEmailVerified: user.isEmailVerified,
    accountType: user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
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
    const updated = await this.prisma.user.update({
      where: { id: userId },
      data: {
        universityId: null,
        institutionalEmail: null,
      },
      include: { university: true },
    });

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
        id: updated.id,
        email: updated.email,
        username: updated.username,
        fullName: updated.fullName,
        branch: updated.branch || null,
        role: updated.role,
        universityId: null,
        universityName: null,
        institutionalEmail: null,
        isEmailVerified: updated.isEmailVerified,
        accountType: 'INDIVIDUAL' as const,
      },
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
      user: {
        id: user.id,
        email: user.email,
        username: user.username,
        fullName: user.fullName,
        branch: user.branch || null,
        role: user.role,
        universityId: user.universityId,
        universityName: user.university ? user.university.name : null,
        institutionalEmail: user.institutionalEmail ?? null, // 🔧 UPDATED: Removed '(user as any)'
        isEmailVerified: user.isEmailVerified,
        accountType: user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
      },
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

    let user = await this.prisma.user.findUnique({
      where: { email: normalizedEmail },
      include: { university: true },
    });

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

    const { accessToken, refreshToken } = await this.issueAuthSession(
      user.id,
      user.email,
      user.role,
      user.universityId,
      user.fullName,
      'Google OAuth Web/App',
    );

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        universityName: user.university?.name ?? null,
        institutionalEmail: user.institutionalEmail ?? null, // 🔧 UPDATED: Added for consistency
        accountType: user.universityId ? 'INSTITUTIONAL' : 'INDIVIDUAL',
      },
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

    // 3. Short-lived Access Token (15 minutes) bound to Session ID
    const accessToken = await this.jwtService.signAsync(
      {
        sub: userId,
        email,
        role,
        universityId: universityId || null,
        fullName,
        sid: session.id,
      },
      { expiresIn: '15m' },
    );

    return {
      accessToken,
      refreshToken,
      sessionId: session.id,
    };
  }

  /**
   * Validates the refresh token, detects token reuse/theft, and issues rotated tokens.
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

    const existingSession = await this.prisma.session.findUnique({
      where: { refreshTokenHash: incomingHash },
      include: { user: true },
    });

    // Anomaly Detection: Token reuse or expired session
    if (!existingSession) {
      throw new UnauthorizedException('Invalid or expired refresh session');
    }

    if (existingSession.isRevoked || existingSession.expiresAt < new Date()) {
      // Security Incident: If an already-revoked token is re-submitted, revoke ALL sessions for this user
      await this.prisma.session.updateMany({
        where: { userId: existingSession.userId },
        data: { isRevoked: true },
      });
      throw new UnauthorizedException('Session revoked due to token reuse detection');
    }

    // Revoke the old session before issuing the new one
    await this.prisma.session.update({
      where: { id: existingSession.id },
      data: { isRevoked: true },
    });

    // Create a fresh rotated session
    return this.createSession(
      existingSession.user.id,
      existingSession.user.email,
      existingSession.user.role,
      existingSession.user.universityId,
      existingSession.user.fullName,
      deviceInfo,
      ipAddress,
    );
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
      const targetOrganizationId = dto.organizationId ?? user.activeOrganizationId;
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