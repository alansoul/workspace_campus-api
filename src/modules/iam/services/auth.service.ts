/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  InternalServerErrorException,
  NotFoundException,
  Optional,
  UnauthorizedException,
} from '@nestjs/common';
/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
import { JwtService } from '@nestjs/jwt';
/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
import { OrganizationMemberStatus, Prisma, WorkspaceMode } from '@prisma/client';
import * as crypto from 'crypto';
/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
import { PrismaService } from '../../../prisma.service.js';
/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
import { PasswordService } from './password.service.js';
/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
import { OtpService } from './otp.service.js';
import { CacheService } from '../../../common/cache/cache.service.js';
/**
 * @file auth.service.ts
 * @description Core Identity & Access Management (IAM) service for domain resolution, OTP/password/OAuth login, account linking, session rotation, and workspace switching.
 * @architecture Injected into `AuthController` and exported by `IamModule`; persists users, sessions, and linked emails in PostgreSQL via `PrismaService`, hashes passwords with `PasswordService`, and manages OTP/challenge state via `OtpService`.
 */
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

/** User roles allowed to enter the `ADMIN` workspace mode or lead an account merge. */
const ADMIN_CAPABLE_ROLES = new Set([
  'ADMIN',
  'CAMPUS_ADMIN',
  'SUPER_ADMIN',
  'SUPPORT_OPERATOR',
  'FINANCE_OPERATOR',
]);

/** Prisma `User` record joined with its optional `university` workspace and `password` credential. */
type UserWithRelations = Prisma.UserGetPayload<{
  include: { university: true; password: true };
}>;

/** Response returned by `resolveDomain` describing whether an email/domain can authenticate and whether an account already exists. */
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

/** Minimal user fields needed to build the sanitized auth payload sent to web/mobile clients. */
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

/**
 * Orchestrates all authentication flows, multi-email account unification, and stateful JWT/refresh-token sessions.
 */
@Injectable()
export class AuthService {
  /**
   * Short-lived (15s) in-flight coalescing cache keyed by hashed refresh token so parallel
   * browser tabs refreshing at the same moment share one rotation instead of triggering reuse detection.
   */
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

  /** Replay-prevention set tracking `sid` values whose one-time Google OAuth bridge code was already exchanged. */
  private static readonly consumedBridgeSessions = new Map<string, number>();

  /** Injects database access (`PrismaService`), Argon2 password hashing, OTP storage, and JWT signing. */
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
    @Optional() private readonly cache?: CacheService,
  ) {}

  /**
   * Invalidates cached user/profile/session entries across L1 and Redis immediately
   * whenever credentials, sessions, profile fields, or permissions change.
   */
  async invalidateUserAuthCache(
    userId: string,
    sessionId?: string,
    invalidateSessions = false,
  ): Promise<void> {
    if (!this.cache) return;
    await Promise.all([
      typeof this.cache.del === 'function' ? this.cache.del(`auth:user:${userId}`) : Promise.resolve(),
      typeof this.cache.del === 'function'
        ? this.cache.del(`auth:optuser:${userId}`)
        : Promise.resolve(),
      typeof this.cache.bumpVersion === 'function'
        ? this.cache.bumpVersion(`auth:profile:ver:${userId}`, 7 * 24 * 3600)
        : Promise.resolve(),
      (invalidateSessions || sessionId) && typeof this.cache.bumpVersion === 'function'
        ? this.cache.bumpVersion(`auth:sessver:${userId}`, 7 * 24 * 3600)
        : Promise.resolve(),
      sessionId && typeof this.cache.del === 'function'
        ? this.cache.del(`auth:sess:${sessionId}`)
        : Promise.resolve(),
    ]);
  }

  /**
   * Converts a database user record into the sanitized client payload, preserving the active login email
   * and computing workspace capability flags.
   */
  private serializeAuthUser(user: SerializableAuthUser, activeEmail: string) {
    // Why: Default workspace capabilities to enabled (`true`) when legacy rows have null flags.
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
    // Step 1: Extract the domain portion whether the caller passed a full email or bare hostname.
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

    // Step 2: Allow personal `@gmail.com` accounts as individual (non-campus) users.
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

    // Step 3: Match non-Gmail domains against verified, non-suspended university domain records.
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

    // Step 4: When a full email was given, include safe flags indicating whether the user already exists.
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

  /**
   * Returns minimal login-routing flags (`accountExists`, `hasPassword`, role hint) for a specific email
   * without fetching or exposing any sensitive user attributes.
   */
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
      // Why: Fall back if a test mock or pre-migration DB lacks the `linkedEmails` relation.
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

  /**
   * Issues a short-lived (2-minute) Proof-of-Work challenge for native desktop/mobile clients
   * so they can prove automated-abuse resistance without rendering a browser Turnstile widget.
   */
  async issueNativeOtpChallenge(clientIp?: string) {
    const jti = crypto.randomUUID();
    const nonce = crypto.randomBytes(16).toString('hex');
    // Why: Difficulty 3 requires SHA-256(`${nonce}:${solution}`) to start with `000` (~4,096 hashes avg).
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

  /**
   * Verifies a native client's Proof-of-Work solution against the signed challenge JWT
   * and atomically consumes its `jti` so the proof cannot be replayed.
   */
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

    // Step 1: Verify JWT signature and expiration.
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

    // Step 2: Validate required challenge claims and optional client IP binding.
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

    // Step 3: Check the SHA-256 Proof-of-Work (`000` prefix) before touching Redis.
    const digest = crypto
      .createHash('sha256')
      .update(`${payload.nonce}:${solution}`)
      .digest('hex');

    if (!digest.startsWith('000')) {
      throw new ForbiddenException('Invalid security challenge proof.');
    }

    // Step 4: Mark this challenge ID (`jti`) as used so it can never be submitted twice.
    const fresh = await this.otpService.consumeNativeChallenge(payload.jti);
    if (!fresh) {
      throw new ForbiddenException(
        'Security challenge already used. Please try again.',
      );
    }
  }

  /**
   * Validates domain rules and account eligibility for the requested OTP flow, then generates and mails a 6-digit code.
   */
  async requestOtp(dto: RequestOtpDto) {
    // Step 1: Ensure the email belongs to Gmail or an active registered university domain.
    const normalizedEmail = dto.email.toLowerCase().trim();
    const purpose = (dto.purpose || 'LOGIN').toUpperCase();

    const resolution = await this.resolveDomain(normalizedEmail);
    if (!resolution.allowed) {
      throw new BadRequestException(
        'Only @gmail.com or admin-registered campus domains are allowed.',
      );
    }

    // Step 2: Enforce purpose-specific account preconditions (e.g., prevent duplicate signup, block suspended accounts).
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

    // Step 3: Generate, persist, and email the OTP; only echo `devOtp` in explicit non-production dev mode.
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

  /**
   * Verifies an email OTP, provisions new accounts when permitted, and either initiates
   * mandatory password setup or signs returning users directly into a session.
   */
  async verifyOtp(dto: VerifyOtpDto) {
    // Step 1: Validate domain and verify the 6-digit OTP against Redis/memory.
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

    // Step 2: Look up the account across primary, institutional, and linked aliases.
    let user = await this.findUserByAnyEmail(normalizedEmail);

    // Step 3: Auto-create new accounts for Gmail signup (`fullName` supplied) or verified campus users;
    // otherwise enforce active account/university checks and sync verification state.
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

    // Step 4: Users without a password yet receive a 10-minute setup grant instead of a full session.
    // First-time: force password setup
    if (!hasPassword) {
      await this.otpService.markPasswordSetupVerified(normalizedEmail);
      return {
        message: 'Email verified. Please create your password.',
        requiresPasswordSetup: true,
        user: this.serializeAuthUser(user, normalizedEmail),
      };
    }

    // Step 5: Returning passworded users get an authenticated session bound to the email they signed in with.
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

  /**
   * Creates an initial Argon2id password credential for a freshly OTP-verified account and issues session tokens.
   */
  async setPassword(dto: SetPasswordDto) {
    // Step 1: Verify the account exists, has a verified email, and does not already have a password.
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

    // Step 2: Consume the one-time setup proof left by `verifyOtp` so nobody can hijack a passwordless account directly.
    const isAuthorized =
      await this.otpService.consumePasswordSetupVerified(normalizedEmail);
    if (!isAuthorized) {
      throw new UnauthorizedException(
        'Password setup session expired or unauthorized. Please verify your email with OTP first.',
      );
    }

    // Step 3: Hash and persist the password credential (plus optional name update) inside one DB transaction.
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

    // Step 4: Reload the finalized user and issue full login session tokens.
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

  /**
   * Records one or more verified email aliases in `userLinkedEmail`, skipping internal `merged+` placeholders.
   */
  private async ensureLinkedEmailsRecorded(
    db: any,
    userId: string,
    entries: Array<{ email?: string | null; kind?: string }>,
  ): Promise<void> {
    if (!db?.userLinkedEmail?.upsert) return;
    for (const entry of entries) {
      const normalized = entry.email?.toLowerCase().trim();
      // Why: Skip synthetic `merged+...` emails created when deactivating merged duplicate accounts.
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

  /**
   * Counts financial contracts, payments, and payouts on an account to block unsafe automatic merges
   * when two separate accounts both hold active financial history.
   */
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

  /**
   * Validates a university email address and sends a 6-digit OTP to link (or merge) it onto the caller's account.
   */
  async requestLinkCampus(userId: string, institutionalEmail: string) {
    // Step 1: Reject Gmail and verify that the email domain belongs to a registered university.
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

    // Step 2: Check whether the caller already has this or another institutional email linked.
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

    // Step 3: Check if another user owns this campus email so the UI can explain that verifying the OTP will merge accounts.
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

  /**
   * Verifies the campus OTP and either links the institutional email directly to the caller
   * or safely merges the caller's Gmail account with an existing campus account via a DB transaction.
   */
  async verifyLinkCampus(
    userId: string,
    institutionalEmail: string,
    otp: string,
  ) {
    // Step 1: Validate campus domain and confirm the 6-digit OTP sent to the university inbox.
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

    // Step 2: Fast path when no other account owns this campus email—simply attach it to `me`.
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
      await this.invalidateUserAuthCache(updated.id);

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

    // Step 3: Conflict check before merging two existing accounts—refuse if both hold financial history.
    // Ownership verified via campus inbox OTP: connect caller's Gmail alias to their unified campus account
    const meFinance = await this.countAccountActivity(me.id);
    const ownerFinance = await this.countAccountActivity(existingOwner.id);
    if (meFinance > 0 && ownerFinance > 0) {
      throw new ConflictException(
        'Both accounts have separate financial contracts or payments and cannot be merged automatically.',
      );
    }

    // Why: Keep the account with admin privileges or existing financial history as `targetUser`, and retire `sourceUser`.
    const meShouldLead =
      (ADMIN_CAPABLE_ROLES.has(me.role) && !ADMIN_CAPABLE_ROLES.has(existingOwner.role)) ||
      (meFinance > 0 && ownerFinance === 0);
    const targetUser = meShouldLead ? me : existingOwner;
    const sourceUser = meShouldLead ? existingOwner : me;

    // Step 4: Atomically deactivate `sourceUser`, revoke its sessions, migrate profile/emails, and promote `targetUser`.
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

      // Why: Rewrite `email` and `username` on the retired user with unique `merged+` prefixes so unique constraints stay free.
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

      // Why: Preserve the student academic profile when moving from a source account onto a target without one.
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

    await Promise.all([
      this.invalidateUserAuthCache(mergedUser.id),
      sourceUser.id !== mergedUser.id
        ? this.invalidateUserAuthCache(sourceUser.id)
        : Promise.resolve(),
    ]);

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

  /**
   * Registers a new institutional student account with email, OTP, username, and Argon2id password in one transaction.
   */
  async verifyAndRegister(dto: VerifyAndRegisterDto) {
    // Step 1: Ensure the email belongs to an active registered campus workspace and verify the OTP.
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

    // Step 2: Hash the password and atomically create both `User` and `PasswordCredential`.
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

      // Step 3: Issue an authenticated session immediately after registration succeeds.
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
      // Why: Translate Prisma unique constraint violation (`P2002`) into an HTTP 409 Conflict.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new ConflictException('Email or username is already taken.');
      }
      throw error;
    }
  }

  /** Convenience alias delegating legacy OTP login calls to `verifyOtp`. */
  async verifyOtpAndLogin(email: string, otp: string, fullName?: string) {
    return this.verifyOtp({ email, otp, fullName });
  }

  /**
   * Authenticates a user with email and password across primary, institutional, or linked email aliases
   * and issues a stateful DB-backed session.
   */
  async login(dto: LoginDto, deviceInfo?: string, ipAddress?: string) {
    // Step 1: Look up user by any connected email and confirm they have a password credential.
    const normalizedEmail = dto.email.toLowerCase().trim();
    const user = await this.findUserByAnyEmail(normalizedEmail);

    if (!user || !user.password) {
      throw new UnauthorizedException(
        'Invalid credentials (No password set yet). Use OTP to sign in.',
      );
    }

    // Step 2: Block suspended users and suspended university workspaces before verifying password hash.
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

    // Step 3: Verify Argon2id password hash and issue session tokens bound to the login email used.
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

  /**
   * Loads the authenticated user's profile, academic metadata, and linked sign-in emails for `GET /auth/me`.
   */
  async getProfile(userId: string, sessionEmail?: string) {
    const loadProfile = async () => {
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

      // Step 1: Safely load linked email aliases (returns empty array on legacy mocks without `userLinkedEmail`).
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

      // Step 2: Keep displaying whichever verified alias the user logged in with on this session.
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
    };

    if (typeof this.cache?.getOrSetVersioned === 'function') {
      const subKey = `auth:profile:${userId}:${(sessionEmail || 'primary').toLowerCase().trim()}`;
      return this.cache.getOrSetVersioned(`auth:profile:ver:${userId}`, subKey, 20, loadProfile);
    }
    return loadProfile();
  }

  /**
   * Applies partial profile and academic updates (trimming text, deduplicating skills) and returns the refreshed profile.
   */
  async updateProfile(
  userId: string,
  dto: UpdateProfileDto,
  sessionEmail?: string,
) {
  // Step 1: Build a partial Prisma update object containing only explicitly supplied DTO fields.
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
      // Why: Normalize skill tags by trimming whitespace, dropping blanks, and deduplicating via `Set`.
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

  // Step 2: Guard against empty PATCH payloads or blank display names.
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

  await this.invalidateUserAuthCache(userId);

  // Return the updated profile using the same response structure as GET /me.
  return this.getProfile(userId, sessionEmail);
}

  /**
   * Unlinks the user's university email and workspace membership, rotating tokens to reflect `INDIVIDUAL` status.
   */
  async unlinkCampus(userId: string) {
    // Step 1: Clear university association on the User row and remove the institutional alias record.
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

    // Step 2: Issue fresh tokens with `universityId: null` so subsequent requests immediately drop campus claims.
    await this.invalidateUserAuthCache(userId);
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

  /**
   * Returns the user's primary email, active institutional email, and all verified linked aliases.
   */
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

  /**
   * Sends a 6-digit OTP to connect a secondary Gmail (or delegates university emails to `requestLinkCampus`).
   */
  async requestAddLinkedEmail(userId: string, rawEmail: string) {
    const normalized = rawEmail.toLowerCase().trim();
    const resolution = await this.resolveDomain(normalized);
    if (!resolution.allowed) {
      throw new BadRequestException(
        'Only @gmail.com or admin-registered university emails can be linked.',
      );
    }
    // Why: Linking an institutional email must go through the campus-linking workflow to attach `universityId`.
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

    // Why: Refuse linking a Gmail already attached to another campus, admin, or financially active account.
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

  /**
   * Verifies the secondary-email OTP and attaches the alias to the caller, retiring any empty duplicate Gmail account.
   */
  async verifyAddLinkedEmail(userId: string, rawEmail: string, otp: string) {
    // Step 1: Validate domain (delegating campus domains) and verify the 6-digit OTP.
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

    // Step 2: If another bare Gmail account holds this address, retire it atomically before recording the alias.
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
        // Why: Rename the deactivated account's email/username so unique DB constraints remain valid.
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

    await Promise.all([
      this.invalidateUserAuthCache(userId),
      existingOwner && existingOwner.id !== userId
        ? this.invalidateUserAuthCache(existingOwner.id)
        : Promise.resolve(),
    ]);

    return {
      message: `${normalized} connected! You can now sign in with this Gmail across Web, Mobile, and Desktop.`,
      ...(await this.listLinkedEmails(userId)),
    };
  }

  /**
   * Removes a secondary linked email alias after verifying ownership and protecting primary/campus emails.
   */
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
    // Why: Deleting the primary or active campus email would break account recovery or campus access.
    if (
      record.email === me.email ||
      (me.institutionalEmail && record.email === me.institutionalEmail)
    ) {
      throw new BadRequestException(
        'Cannot remove your primary login email or active university email from linked aliases.',
      );
    }

    await repo.delete({ where: { id: emailId } });
    await this.invalidateUserAuthCache(userId);
    return {
      message: `Removed ${record.email} from linked sign-in emails.`,
      ...(await this.listLinkedEmails(userId)),
    };
  }

  /**
   * Replaces (or creates) an account's Argon2id password after verifying an OTP and issues a fresh session.
   */
  async resetPassword(dto: ResetPasswordDto) {
    // Step 1: Locate the user across any connected email and verify the reset OTP.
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

    // Step 2: Hash and upsert the `PasswordCredential` row inside a transaction.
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

    // Step 3: Sign the user in with fresh access and refresh tokens.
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

  /**
   * Completes Google OAuth login by enforcing domain rules, auto-provisioning new users,
   * creating a DB session, and minting a short-lived `bridgeCode` for the Next.js cookie bridge.
   */
  async handleGoogleOAuthLogin(profile: {
    email?: string;
    fullName: string;
    avatarUrl?: string | null;
  }) {
    if (!profile.email) {
      throw new BadRequestException('Google account did not provide an email.');
    }

    // Step 1: Confirm the Google email is `@gmail.com` or an admin-registered campus domain.
    const normalizedEmail = profile.email.toLowerCase().trim();
    const resolution = await this.resolveDomain(normalizedEmail);

    if (!resolution.allowed) {
      throw new UnauthorizedException(
        'Only @gmail.com or admin-registered university Google accounts are allowed.',
      );
    }

    // Step 2: Look up existing user by any alias or provision a new verified student account.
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

    // Step 3: Issue the session and wrap its `sid` in a 2-minute signed bridge token for web cookie handoff.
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
    // Step 1: Verify the signed 2-minute bridge JWT and its `google-cookie-bridge` payload type.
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

    // Step 2: Sweep expired entries and reject bridge code replays via the in-memory consumed set.
    const now = Date.now();
    for (const [k, exp] of AuthService.consumedBridgeSessions.entries()) {
      if (exp <= now) AuthService.consumedBridgeSessions.delete(k);
    }
    if (AuthService.consumedBridgeSessions.has(payload.sid)) {
      throw new UnauthorizedException('OAuth bridge code has already been redeemed.');
    }
    AuthService.consumedBridgeSessions.set(payload.sid, now + 3 * 60_000);

    // Step 3: Confirm the temporary session and user are still valid and unrevoked in Postgres.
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

    // Step 4: Revoke the temporary bridge session and rotate into a fresh session bound to the browser's metadata.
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

  /** Signs a stateless JWT when no `Session` repository is present (e.g., minimal unit-test mocks). */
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

  /**
   * Issues a DB-backed session (`createSession`) when `prisma.session.create` exists,
   * falling back to a stateless JWT in stripped-down test environments.
   */
  private async issueAuthSession(
    userId: string,
    email: string,
    role: string,
    universityId: string | null | undefined,
    fullName: string,
    deviceInfo?: string,
    ipAddress?: string,
  ): Promise<{ accessToken: string; refreshToken: string | null; sessionId: string | null }> {
    // Why: Checking for `session.create` lets unit tests mock `prisma.user` without mocking `prisma.session`.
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
   * Generates a JWT Access Token (24h default via `JWT_ACCESS_EXPIRES_IN`) bound to the database
   * Session ID (`sid`) and a secure random 7-day Refresh Token stored SHA-256 hashed in `Session`.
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

    // Step 1: Hash the incoming raw refresh token with SHA-256 to match the stored DB digest.
    const incomingHash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    // Step 2: Sweep expired entries from the 15s multi-tab grace cache and reuse any active rotation promise.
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

    // Step 3: Check Redis shared grace cache (survives Render restarts/cold starts) before DB lookup,
    // then perform atomic DB lookup, token-reuse detection, revocation, and new session creation.
    const sessionPromise = (async () => {
      if (typeof this.cache?.get === 'function') {
        const remoteGrace = await this.cache.get<{
          userId?: string;
          accessToken: string;
          refreshToken: string;
          sessionId?: string;
          rotatedAt?: number;
        }>(`auth:grace:${incomingHash}`);
        if (remoteGrace?.accessToken && remoteGrace?.refreshToken) {
          const revokedAllAt = remoteGrace.userId
            ? await this.cache.get<number>(`auth:revoked_all:${remoteGrace.userId}`)
            : null;
          if (!revokedAllAt || (remoteGrace.rotatedAt ?? 0) > revokedAllAt) {
            return {
              accessToken: remoteGrace.accessToken,
              refreshToken: remoteGrace.refreshToken,
              sessionId: remoteGrace.sessionId || '',
            };
          }
        }
      }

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

      const expiresAtMs =
        existingSession.expiresAt instanceof Date
          ? existingSession.expiresAt.getTime()
          : new Date(existingSession.expiresAt).getTime();

      if (existingSession.isRevoked || expiresAtMs < Date.now()) {
        // Security Incident: Only triggered outside the 20s multi-tab/restart grace window
        // Why: Reuse of an already-rotated token suggests theft, so revoke ALL sessions for that user.
        await this.prisma.session.updateMany({
          where: { userId: existingSession.userId },
          data: { isRevoked: true },
        });
        await this.cache?.set?.(`auth:revoked_all:${existingSession.userId}`, Date.now(), 30);
        await this.invalidateUserAuthCache(existingSession.userId, existingSession.id);
        throw new UnauthorizedException('Session revoked due to token reuse detection');
      }

      await this.prisma.session.update({
        where: { id: existingSession.id },
        data: { isRevoked: true },
      });
      await this.invalidateUserAuthCache(existingSession.userId, existingSession.id);

      const issued = await this.createSession(
        existingSession.user.id,
        existingSession.user.email,
        existingSession.user.role,
        existingSession.user.universityId,
        existingSession.user.fullName,
        deviceInfo,
        ipAddress,
      );

      if (typeof this.cache?.set === 'function') {
        await this.cache.set(
          `auth:grace:${incomingHash}`,
          {
            userId: existingSession.userId,
            accessToken: issued.accessToken,
            refreshToken: issued.refreshToken,
            sessionId: issued.sessionId,
            rotatedAt: Date.now(),
          },
          20,
        );
      }

      return issued;
    })();

    // Step 4: Cache the in-flight rotation for 20 seconds; evict immediately if rotation fails.
    AuthService.refreshGraceCache.set(incomingHash, {
      expiresAt: now + 20_000,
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

    // Why: Only the SHA-256 hash of a refresh token is stored in the `Session` table.
    const hash = crypto
      .createHash('sha256')
      .update(rawRefreshToken)
      .digest('hex');

    AuthService.refreshGraceCache.delete(hash);
    await this.cache?.del?.(`auth:grace:${hash}`);

    const sessionRepo = (this.prisma as any).session;
    const existing =
      typeof sessionRepo?.findUnique === 'function'
        ? await sessionRepo
            .findUnique({
              where: { refreshTokenHash: hash },
              select: { id: true, userId: true },
            })
            .catch(() => null)
        : null;

    await this.prisma.session.updateMany({
      where: { refreshTokenHash: hash },
      data: { isRevoked: true },
    });

    if (existing?.userId) {
      await this.invalidateUserAuthCache(existing.userId, existing.id);
    }
  }

  /**
   * Revokes all active sessions across all devices for an account.
   */
  async revokeAllUserSessions(userId: string) {
    const sessionRepo = (this.prisma as any).session;
    const activeSessions: Array<{ id: string }> =
      typeof sessionRepo?.findMany === 'function'
        ? await sessionRepo
            .findMany({
              where: { userId, isRevoked: false },
              select: { id: true },
            })
            .catch(() => [])
        : [];

    await this.prisma.session.updateMany({
      where: { userId },
      data: { isRevoked: true },
    });

    await this.cache?.set?.(`auth:revoked_all:${userId}`, Date.now(), 30);
    await Promise.all([
      this.invalidateUserAuthCache(userId, undefined, true),
      ...activeSessions.map((s) => this.cache?.del?.(`auth:sess:${s.id}`) ?? Promise.resolve()),
    ]);
  }

  /**
   * Switches a single user account between CLIENT, FREELANCER, AGENCY, and verified ADMIN modes.
   */
  async switchWorkspaceMode(userId: string, dto: SwitchWorkspaceModeDto) {
    // Step 1: Load the user's role and per-mode capability flags.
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

    // Step 2: Verify the user holds permission/capability to enter the requested mode.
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

    // Step 3: For AGENCY mode (or explicit `organizationId`), verify active organization membership.
    let nextOrganizationId = user.activeOrganizationId ?? null;
    if (dto.mode === WorkspaceMode.AGENCY || dto.organizationId) {
      let targetOrganizationId = dto.organizationId ?? user.activeOrganizationId;
      // Why: Default to the user's earliest active agency membership when switching into AGENCY without an explicit org ID.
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

    // Step 4: Persist the active workspace mode and organization on the User record.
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

    await this.invalidateUserAuthCache(userId);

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
    // Why: Confirm ownership (`existing.userId === userId`) so users cannot revoke another user's session ID.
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

    await this.invalidateUserAuthCache(userId, sessionId);

    return { revoked: true, sessionId };
  }
}