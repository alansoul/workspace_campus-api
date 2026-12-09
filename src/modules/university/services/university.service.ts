import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as crypto from 'crypto';
import { PrismaService } from '../../../prisma.service.js';
import { CloudStorageService } from '../../../common/storage/cloud-storage.service.js';
import { PasswordService } from '../../iam/services/password.service.js';
import { OtpService } from '../../iam/services/otp.service.js';
import {
  buildBatchBranchKey,
  cleanAcademicMessageText,
  computeIiitSubjectCredits,
  sanitizeTimetableDays,
} from '../utils/academic-text.utils.js';
import {
  ClaimUniversityDto,
  RequestUniversityOtpDto,
  CreateNoteDto,
  CreateQuestionDto,
  CreateAssignmentDto,
  CreateStudentTaskDto,
  CreateComplaintDto,
  CreateFacultyDto,
  CreateLostFoundDto,
} from '../dto/university.dto.js';

const BLOCKED_DOMAINS = new Set([
  'gmail.com',
  'yahoo.com',
  'outlook.com',
  'hotmail.com',
  'icloud.com',
  'proton.me',
  'aol.com',
]);

/**
 * Ensures claimed domains match or are explicit subdomains of the verified email domain.
 * Prevents claiming broad root/country zones (e.g., claiming edu.in from college.edu.in).
 */
function isDomainRelated(domain: string, emailDomain: string): boolean {
  return domain === emailDomain || domain.endsWith(`.${emailDomain}`);
}

/**
 * Identifies standard institutional student email conventions.
 */
function isStudentEmail(email: string): boolean {
  const [localPart, domainPart] = email.toLowerCase().split('@');
  if (!localPart || !domainPart) return false;

  // Student subdomain indicators
  if (
    domainPart.startsWith('student.') ||
    domainPart.includes('.std.') ||
    domainPart.includes('.student.')
  ) {
    return true;
  }

  // Common campus roll number or batch ID patterns (e.g., 21bcs042, btech2024, or 5+ consecutive digits)
  const matchesRollPattern =
    /^[a-z]{0,4}\d{4,8}[a-z0-9]*$/i.test(localPart) ||
    /\d{5,}/.test(localPart);

  return matchesRollPattern;
}

@Injectable()
export class UniversityService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly passwordService: PasswordService,
    private readonly otpService: OtpService,
    private readonly jwtService: JwtService,
    @Optional() private readonly cloudStorage?: CloudStorageService,
  ) {}

  // ==========================================
  // AUTHENTICATION & ONBOARDING (UNTOUCHED)
  // ==========================================

  async requestOtp(dto: RequestUniversityOtpDto) {
    const email = dto.email.toLowerCase().trim();

    // Security Gate: Reject student emails from claiming university administration
    if (isStudentEmail(email)) {
      throw new BadRequestException(
        'Student email accounts cannot claim administrative management of an institution.',
      );
    }

    const emailDomain = email.split('@')[1];
    const domains = dto.domains.map((d) => d.toLowerCase().trim()).filter(Boolean);

    if (!emailDomain || BLOCKED_DOMAINS.has(emailDomain)) {
      throw new BadRequestException('Please use an official institutional email.');
    }

    if (domains.length === 0) {
      throw new BadRequestException('At least one institutional domain must be provided.');
    }

    for (const d of domains) {
      if (BLOCKED_DOMAINS.has(d)) {
        throw new BadRequestException(`Generic domain @${d} cannot be claimed.`);
      }
      if (!isDomainRelated(d, emailDomain)) {
        throw new BadRequestException(
          `Domain @${d} is not part of the institutional domain structure of @${emailDomain}.`,
        );
      }
    }

    const existingDomain = await this.prisma.universityDomain.findFirst({
      where: { domain: { in: domains, mode: 'insensitive' } },
    });

    if (existingDomain) {
      throw new ConflictException(
        `Domain @${existingDomain.domain} is already registered in the system.`,
      );
    }

    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      throw new ConflictException('An account with this email already exists.');
    }

    // Generate, save, and dispatch single-use OTP via MailService inside OtpService
    await this.otpService.generateAndSaveOtp(email, 'UNIVERSITY_CLAIM');

    return {
      message: `Verification code sent to ${email}`,
    };
  }

  async claim(dto: ClaimUniversityDto) {
    const email = dto.contactEmail.toLowerCase().trim();

    // Security Gate: Reject student emails from claiming university administration
    if (isStudentEmail(email)) {
      throw new BadRequestException(
        'Student email accounts cannot claim administrative management of an institution.',
      );
    }

    const emailDomain = email.split('@')[1];
    const domains = dto.domains.map((d) => d.toLowerCase().trim()).filter(Boolean);
    const shortCode = dto.shortCode.toUpperCase().trim();
    const contactName = dto.contactName.trim();

    if (!emailDomain || BLOCKED_DOMAINS.has(emailDomain)) {
      throw new BadRequestException('Invalid institutional contact email.');
    }

    if (domains.length === 0) {
      throw new BadRequestException('At least one campus domain must be claimed.');
    }

    for (const d of domains) {
      if (BLOCKED_DOMAINS.has(d)) {
        throw new BadRequestException(`Generic domain @${d} cannot be claimed.`);
      }
      if (!isDomainRelated(d, emailDomain)) {
        throw new BadRequestException(
          `Domain @${d} does not belong to the institution represented by @${emailDomain}.`,
        );
      }
    }

    const existingDomain = await this.prisma.universityDomain.findFirst({
      where: { domain: { in: domains, mode: 'insensitive' } },
    });
    if (existingDomain) {
      throw new ConflictException(`Domain @${existingDomain.domain} is already registered.`);
    }

    const existingCode = await this.prisma.university.findUnique({
      where: { shortCode },
    });
    if (existingCode) {
      throw new ConflictException(`Short code ${shortCode} is already in use.`);
    }

    const existingUser = await this.prisma.user.findUnique({ where: { email } });
    if (existingUser) {
      throw new ConflictException('An account with this email already exists.');
    }

    // Verify OTP
    const isValidOtp = await this.otpService.verifyOtp(email, dto.otp);
    if (!isValidOtp) {
      throw new BadRequestException('Invalid or expired verification code.');
    }

    const passwordHash = await this.passwordService.hash(dto.password);
    const baseUsername = contactName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '_')
      .replace(/^_+|_+$/g, '')
      .slice(0, 15);
    const randomHex = crypto.randomBytes(2).toString('hex');
    const username = `${baseUsername || 'admin'}_admin_${randomHex}`;

    const result = await this.prisma.$transaction(async (tx) => {
      const university = await tx.university.create({
        data: {
          name: dto.name.trim(),
          shortCode,
          contactName,
          contactEmail: email,
          status: 'ACTIVE',
          domains: {
            create: domains.map((domain, idx) => ({
              domain: domain.toLowerCase().trim(),
              isPrimary: idx === 0,
              isVerified: true,
            })),
          },
        },
      });

      const adminUser = await tx.user.create({
        data: {
          email,
          username,
          fullName: contactName,
          universityId: university.id,
          role: 'ADMIN',
          status: 'ACTIVE',
          isEmailVerified: true,
        },
      });

      await tx.passwordCredential.create({
        data: {
          userId: adminUser.id,
          passwordHash,
        },
      });

      return { university, adminUser };
    });

    const accessToken = await this.jwtService.signAsync({
      sub: result.adminUser.id,
      email: result.adminUser.email,
      role: result.adminUser.role,
      universityId: result.university.id,
      fullName: result.adminUser.fullName,
    });

    return {
      message: 'University registered and Admin account activated!',
      accessToken,
      user: {
        id: result.adminUser.id,
        email: result.adminUser.email,
        username: result.adminUser.username,
        fullName: result.adminUser.fullName,
        role: result.adminUser.role,
        universityId: result.university.id,
        universityName: result.university.name,
        isEmailVerified: true,
      },
      university: {
        id: result.university.id,
        name: result.university.name,
        shortCode: result.university.shortCode,
      },
    };
  }

  // ==========================================
  // CAMPUS NOTICES & CIRCULARS
  // ==========================================

  async getNotices(universityId: string) {
    const rows = await (this.prisma as any).notice.findMany({
      where: { universityId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row: any) => ({
      ...row,
      title: cleanAcademicMessageText(row.title) || row.title,
      summary: cleanAcademicMessageText(row.summary) || row.summary,
    }));
  }

  async createNotice(
    universityId: string,
    authorId: string,
    body: { title: string; category?: string; summary: string; isImportant?: boolean },
  ) {
    return (this.prisma as any).notice.create({
      data: {
        universityId,
        authorId,
        title: cleanAcademicMessageText(body.title) || body.title,
        category: body.category || 'General',
        summary: cleanAcademicMessageText(body.summary) || body.summary,
        isImportant: Boolean(body.isImportant),
        isUnread: true,
        dateStr: `${new Date().toLocaleDateString([], { month: 'short', day: 'numeric' })} · Circular`,
      },
    });
  }

// ==========================================
  // GOOGLE GMAIL INTEGRATIONS (DATABASE PERSISTENCE)
  // ==========================================

  async getUserGmailCredential(userId: string) {
    return (this.prisma as any).universityIntegration.findUnique({
      where: {
        userId_provider: {
          userId,
          provider: 'google_gmail',
        },
      },
    });
  }

  async saveGmailCredentials(
    userId: string,
    tokens: {
      email?: string;
      accessToken: string;
      refreshToken?: string;
      expiresIn?: number;
    },
  ) {
    const expiresAt = tokens.expiresIn
      ? new Date(Date.now() + tokens.expiresIn * 1000)
      : undefined;

    return (this.prisma as any).universityIntegration.upsert({
      where: {
        userId_provider: {
          userId,
          provider: 'google_gmail',
        },
      },
      update: {
        ...(tokens.email ? { email: tokens.email } : {}),
        accessToken: tokens.accessToken,
        ...(tokens.refreshToken ? { refreshToken: tokens.refreshToken } : {}),
        expiresAt,
      },
      create: {
        userId,
        provider: 'google_gmail',
        email: tokens.email || null,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken,
        expiresAt,
      },
    });
  }

  async disconnectGmail(userId: string) {
    const repo = (this.prisma as any).universityIntegration;
    if (repo?.deleteMany) {
      await repo.deleteMany({
        where: { userId, provider: 'google_gmail' },
      });
    }
    return { disconnected: true };
  }

  async saveSyncedGmailEvents(
    userId: string,
    events: Array<{
      externalId: string;
      title: string;
      description?: string;
      venue?: string;
      organizer?: string;
      sourceUrl?: string;
      startsAt: Date;
      endsAt?: Date | null;
      isUnread?: boolean;
    }>,
  ) {
    const repo = (this.prisma as any).syncedExternalEvent;
    if (!repo?.upsert || !userId || events.length === 0) return 0;

    let count = 0;
    for (const evt of events) {
      try {
        await repo.upsert({
          where: {
            userId_source_externalId: {
              userId,
              source: 'gmail',
              externalId: evt.externalId.slice(0, 190),
            },
          },
          create: {
            userId,
            source: 'gmail',
            externalId: evt.externalId.slice(0, 190),
            title: evt.title.slice(0, 235),
            description: evt.description ?? null,
            venue: evt.venue ? evt.venue.slice(0, 195) : null,
            organizer: evt.organizer ? evt.organizer.slice(0, 155) : null,
            sourceUrl: evt.sourceUrl ?? null,
            startsAt: evt.startsAt,
            endsAt: evt.endsAt ?? null,
            isUnread: Boolean(evt.isUnread),
            syncedAt: new Date(),
          },
          update: {
            title: evt.title.slice(0, 235),
            description: evt.description ?? null,
            venue: evt.venue ? evt.venue.slice(0, 195) : null,
            organizer: evt.organizer ? evt.organizer.slice(0, 155) : null,
            sourceUrl: evt.sourceUrl ?? null,
            startsAt: evt.startsAt,
            endsAt: evt.endsAt ?? null,
            isUnread: Boolean(evt.isUnread),
            syncedAt: new Date(),
          },
        });
        count += 1;
      } catch {
        // Ignore single row errors so batch sync keeps going
      }
    }
    return count;
  }

  async getSyncedGmailEvents(userId: string) {
    const repo = (this.prisma as any).syncedExternalEvent;
    if (!repo?.findMany || !userId) return [];
    try {
      return await repo.findMany({
        where: { userId },
        orderBy: { startsAt: 'desc' },
        take: 40,
      });
    } catch {
      return [];
    }
  }

  // ==========================================
  // CAMPUS EVENTS (MULTI-USER & RSVP PERSISTENCE)
  // ==========================================

  async getEvents(universityId: string, currentUserId?: string) {
    const events = await (this.prisma as any).campusEvent.findMany({
      where: { universityId },
      include: {
        interests: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    return events.map((evt: any) => {
      const interests = Array.isArray(evt.interests) ? evt.interests : [];
      let attendees: any[] = [];
      if (Array.isArray(evt.attendees)) {
        attendees = evt.attendees;
      } else if (typeof evt.attendees === 'string') {
        try {
          attendees = JSON.parse(evt.attendees);
        } catch {
          attendees = [];
        }
      }

      // Count is taken from interests table or attendees array
      const count = interests.length > 0 ? interests.length : attendees.length;

      // Check if current authenticated user has registered
      const isInterested = currentUserId
        ? (interests.some((i: any) => i.userId === currentUserId) ||
           attendees.some((a: any) => a.id === currentUserId || a.email === currentUserId))
        : Boolean(evt.isInterested);

      return {
        ...evt,
        registeredCount: count,
        attendees,
        isInterested,
      };
    });
  }

  async createEvent(
    universityId: string,
    authorId: string,
    body: {
      title: string;
      category?: string;
      description: string;
      dateTimeStr: string;
      venue: string;
      organizer?: string;
      organizerContact?: string;
    },
  ) {
    const event = await (this.prisma as any).campusEvent.create({
      data: {
        universityId,
        authorId,
        title: body.title,
        category: body.category || 'Club',
        description: body.description,
        dateTimeStr: body.dateTimeStr,
        venue: body.venue,
        organizer: body.organizer || 'Campus Community',
        organizerContact: body.organizerContact || null,
        attendees: [],
      },
    });

    return {
      ...event,
      registeredCount: 0,
      attendees: [],
      isInterested: false,
    };
  }

  async toggleEventInterest(
    id: string,
    interested: boolean,
    user?: { id: string; fullName?: string; email?: string },
    _universityId?: string,
  ) {
    try {
      const existing = await (this.prisma as any).campusEvent.findUnique({
        where: { id },
      });

      if (!existing) {
        return { id, isInterested: interested, attendees: [], registeredCount: 0, synced: false };
      }

      let attendees: any[] = [];
      if (Array.isArray(existing.attendees)) {
        attendees = [...existing.attendees];
      } else if (typeof existing.attendees === 'string') {
        try {
          attendees = JSON.parse(existing.attendees);
        } catch {
          attendees = [];
        }
      }

      const studentId = user?.id || 'anonymous-student';
      const studentName = user?.fullName || 'Anonymous Student';
      const studentEmail = user?.email || 'student@campus.edu.in';

      const existingIndex = attendees.findIndex(
        (a) => a.id === studentId || (studentEmail && a.email?.toLowerCase() === studentEmail.toLowerCase()),
      );

      if (interested) {
        if (existingIndex === -1) {
          attendees.push({
            id: studentId,
            fullName: studentName,
            email: studentEmail,
            registeredAt: new Date().toISOString(),
          });
        }

        // Persist to EventInterest relation table
        try {
          await (this.prisma as any).eventInterest.upsert({
            where: {
              eventId_userId: { eventId: id, userId: studentId },
            },
            update: {},
            create: {
              eventId: id,
              userId: studentId,
              userEmail: studentEmail,
              userName: studentName,
            },
          });
        } catch {}
      } else {
        if (existingIndex !== -1) {
          attendees.splice(existingIndex, 1);
        }

        try {
          await (this.prisma as any).eventInterest.deleteMany({
            where: { eventId: id, userId: studentId },
          });
        } catch {}
      }

      const updated = await (this.prisma as any).campusEvent.update({
        where: { id },
        data: {
          attendees,
        },
      });

      return {
        ...updated,
        registeredCount: attendees.length,
        attendees,
        isInterested: interested,
      };
    } catch (error) {
      console.error('Error toggling event interest:', error);
      return { id, isInterested: interested, attendees: [], registeredCount: 0, error: true };
    }
  }
  
  // ==========================================
  // ASSIGNMENTS & COURSEWORK (SELF-HEALING)
  // ==========================================

  async getAssignments(universityId: string) {
    const rows = await (this.prisma as any).assignment.findMany({
      where: { universityId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((row: any) => ({
      ...row,
      title: cleanAcademicMessageText(row.title) || row.title,
      description: cleanAcademicMessageText(row.description) || row.description,
    }));
  }

  async updateAssignmentStatus(
    id: string,
    status: string,
    universityId?: string,
  ) {
    try {
      const existing = await (this.prisma as any).assignment.findUnique({
        where: { id },
      });

      if (!existing) {
        if (!universityId) {
          throw new BadRequestException('Institutional university workspace required.');
        }
        // Persist default preset card scoped strictly to the student's authenticated university
        return await (this.prisma as any).assignment.create({
          data: {
            id,
            universityId,
            title:
              id === 'asg-1'
                ? 'C Programming — Pointer Array Dynamic Allocation'
                : id === 'asg-2'
                  ? 'Linear Algebra — Eigenvalues and Diagonalization'
                  : 'Coursework Assignment',
            subject:
              id === 'asg-1'
                ? 'Programming with C'
                : id === 'asg-2'
                  ? 'Linear Algebra'
                  : 'General',
            status,
            dueDate: 'Due soon',
          },
        });
      }

      // 🛡️ Multi-Tenant Gate: Prevent cross-tenant mutation of another university's coursework
      if (universityId && existing.universityId && existing.universityId !== universityId) {
        throw new BadRequestException('Unauthorized: Assignment belongs to a different university.');
      }

      return await (this.prisma as any).assignment.update({
        where: { id },
        data: { status },
      });
    } catch (err: unknown) {
      if (err instanceof BadRequestException) throw err;
      return { id, status, synced: true };
    }
  }

  // ==========================================
  // ATTENDANCE TRACKING
  // ==========================================

  async getAttendance(universityId: string, studentId: string) {
    return (this.prisma as any).attendanceRecord.findMany({
      where: { universityId, studentId },
      orderBy: { updatedAt: 'desc' },
    });
  }

  async deleteAttendance(universityId: string, studentId: string, subjectName: string) {
    return (this.prisma as any).attendanceRecord.deleteMany({
      where: {
        universityId,
        studentId,
        subject: {
          equals: subjectName,
          mode: 'insensitive',
        },
      },
    });
  }

  async logAttendance(
    universityId: string,
    studentId: string,
    subjectName: string,
    attended: boolean,
  ) {
    const existing = await (this.prisma as any).attendanceRecord.findFirst({
      where: {
        universityId,
        studentId,
        subject: subjectName,
      },
    });

    if (existing) {
      const newTotal = existing.totalClasses + 1;
      const newAttended = attended ? existing.attended + 1 : existing.attended;
      const newMissed = !attended ? existing.missed + 1 : existing.missed;
      const newPct = Math.round((newAttended / newTotal) * 100);
      const isWarning = newPct < 75;

      return (this.prisma as any).attendanceRecord.update({
        where: { id: existing.id },
        data: {
          totalClasses: newTotal,
          attended: newAttended,
          missed: newMissed,
          attendancePct: newPct,
          isWarning,
          statusText: isWarning
            ? `Warning: ${newPct}% is below the mandatory 75% threshold.`
            : `Current attendance: ${newPct}%. On track.`,
        },
      });
    }

    // First class logged for this subject
    const totalClasses = 1;
    const attendedCount = attended ? 1 : 0;
    const missedCount = attended ? 0 : 1;
    const attendancePct = attended ? 100 : 0;
    const isWarning = attendancePct < 75;

    return (this.prisma as any).attendanceRecord.create({
      data: {
        universityId,
        studentId,
        subject: subjectName,
        totalClasses,
        attended: attendedCount,
        missed: missedCount,
        attendancePct,
        isWarning,
        statusText: isWarning
          ? 'Warning: Attendance is below 75% threshold.'
          : 'Attendance recorded: On track.',
      },
    });
  }

  async adjustAttendance(
    universityId: string,
    studentId: string,
    subjectName: string,
    attendedCount: number,
    totalCount: number,
  ) {
    const validTotal = Math.max(0, totalCount);
    const validAttended = Math.min(validTotal, Math.max(0, attendedCount));
    const validMissed = validTotal - validAttended;
    const pct = validTotal > 0 ? Math.round((validAttended / validTotal) * 100) : 100;
    const isWarning = pct < 75;

    return (this.prisma as any).attendanceRecord.upsert({
      where: {
        studentId_subject_universityId: {
          studentId,
          subject: subjectName,
          universityId,
        },
      },
      update: {
        totalClasses: validTotal,
        attended: validAttended,
        missed: validMissed,
        attendancePct: pct,
        isWarning,
        statusText: isWarning
          ? `Warning: ${pct}% is below 75% threshold.`
          : `Current attendance: ${pct}%. On track.`,
      },
      create: {
        universityId,
        studentId,
        subject: subjectName,
        totalClasses: validTotal,
        attended: validAttended,
        missed: validMissed,
        attendancePct: pct,
        isWarning,
        statusText: isWarning
          ? `Warning: ${pct}% is below 75% threshold.`
          : `Current attendance: ${pct}%. On track.`,
      },
    });
  }

  // ==========================================
  // NOTES & QUESTIONS (PRESERVED)
  // ==========================================

  async getNotes(universityId: string, branch?: string, semester?: number) {
    const whereClause: {
      universityId: string;
      branch?: string;
      semester?: number;
    } = { universityId };

    if (branch) whereClause.branch = branch;
    if (semester) whereClause.semester = Number(semester);

    return this.prisma.note.findMany({
      where: whereClause,
      include: { author: { select: { fullName: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createNote(universityId: string, authorId: string, dto: CreateNoteDto) {
    const resolvedFileUrl =
      (await this.cloudStorage?.materializeUrlOrUploadDataUri?.(dto.fileUrl, {
        domain: 'academics',
        subBucket: 'notes',
        filePrefix: 'note',
        defaultFileName: `${(dto.title || 'note').replace(/[^a-zA-Z0-9._-]/g, '_')}.pdf`,
      })) ?? dto.fileUrl;
    return this.prisma.note.create({
      data: {
        title: dto.title,
        subject: dto.subject,
        semester: dto.semester,
        branch: dto.branch,
        fileUrl: resolvedFileUrl || dto.fileUrl,
        authorId,
        universityId,
      },
      include: { author: { select: { fullName: true } } },
    });
  }

  async getQuestions(universityId: string) {
    return this.prisma.question.findMany({
      where: { universityId },
      include: { author: { select: { fullName: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createQuestion(universityId: string, authorId: string, dto: CreateQuestionDto) {
    return this.prisma.question.create({
      data: {
        title: dto.title,
        subject: dto.subject,
        description: dto.description,
        authorId,
        universityId,
      },
      include: { author: { select: { fullName: true } } },
    });
  }

  async getResources(universityId: string) {
    const [faculty, lostItems] = await Promise.all([
      this.prisma.facultyMember.findMany({
        where: { universityId },
        orderBy: { createdAt: 'desc' },
      }),
      this.prisma.lostFoundItem.findMany({
        where: { universityId },
        orderBy: { createdAt: 'desc' },
      }),
    ]);
    return { faculty, lostItems };
  }

  async saveExtractedFaculty(
    universityId: string,
    facultyList: Array<{
      name: string;
      department?: string;
      cabin?: string;
      officeHours?: string;
      email?: string;
    }>,
  ) {
    if (!facultyList.length) return { count: 0 };
    return this.prisma.facultyMember.createMany({
      data: facultyList.map((f) => ({
        universityId,
        name: f.name,
        department: f.department || 'Academics',
        cabin: f.cabin || 'Main Campus',
        officeHours: f.officeHours || 'By appointment',
        email: f.email || '',
      })),
    });
  }

  // ==========================================
  // UNIVERSITY TIMETABLE PERSISTENCE
  // ==========================================

  async getTimetable(
    branch: string,
    semester: number,
    universityId?: string,
    batch?: string,
  ) {
    if (!universityId || universityId === 'null' || universityId === 'undefined') {
      return { schedule: [], roomNo: '', effectiveDate: '' };
    }

    const batchKey = buildBatchBranchKey(branch, batch);
    let record = await (this.prisma as any).timetable.findFirst({
      where: {
        branch: batchKey,
        semester: Number(semester),
        universityId,
      },
      orderBy: { updatedAt: 'desc' },
    });

    if (!record && batchKey !== branch) {
      record = await (this.prisma as any).timetable.findFirst({
        where: {
          branch,
          semester: Number(semester),
          universityId,
        },
        orderBy: { updatedAt: 'desc' },
      });
    }

    if (!record) {
      return { schedule: [], roomNo: '', effectiveDate: '', batch: batch || 'All' };
    }

    return {
      ...record,
      branch: branch,
      batch: batch || 'All',
      schedule: sanitizeTimetableDays(record.schedule),
    };
  }

  async saveTimetable(dto: {
    branch: string;
    semester: number;
    batch?: string;
    schedule: any;
    subjects?: any[];
    roomNo?: string;
    effectiveDate?: string;
    universityId?: string;
  }) {
    if (!dto.universityId || dto.universityId === 'null' || dto.universityId === 'undefined') {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const universityId = dto.universityId;
    const semester = Number(dto.semester);
    const cleanBranch = (dto.branch || 'CSE').trim().toUpperCase();
    const branchKey = buildBatchBranchKey(cleanBranch, dto.batch);
    const cleanedSchedule = sanitizeTimetableDays(dto.schedule);

    const saved = await (this.prisma as any).timetable.upsert({
      where: {
        universityId_branch_semester: {
          universityId,
          branch: branchKey,
          semester,
        },
      },
      update: {
        schedule: cleanedSchedule,
        roomNo: dto.roomNo || null,
        effectiveDate: dto.effectiveDate || null,
      },
      create: {
        universityId,
        branch: branchKey,
        semester,
        schedule: cleanedSchedule,
        roomNo: dto.roomNo || null,
        effectiveDate: dto.effectiveDate || null,
      },
    });

    // Synchronize PostgreSQL SubjectCatalog whenever the branch timetable is deployed
    // so Web, Mobile, and Desktop Subjects & Credits match the uploaded PDF automatically.
    try {
      const existingCatalogCount = await (this.prisma as any).subjectCatalog.count({
        where: { universityId, branch: cleanBranch, semester },
      });

      if (branchKey === cleanBranch || existingCatalogCount === 0) {
        const subjectMap = new Map<
          string,
          { code: string; name: string; faculty?: string; room?: string; weeklyHours: number }
        >();

        if (Array.isArray(dto.subjects) && dto.subjects.length > 0) {
          for (const sub of dto.subjects) {
            const name = String(sub?.name || sub?.subjectName || '').trim();
            if (!name) continue;
            const code = String(
              sub?.code || name.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() || 'SUB101',
            )
              .trim()
              .slice(0, 30);
            subjectMap.set(`${code}:${name.toLowerCase()}`, {
              code,
              name: name.slice(0, 155),
              faculty: sub?.faculty ? String(sub.faculty).slice(0, 115) : undefined,
              room: sub?.room ? String(sub.room).slice(0, 55) : dto.roomNo || undefined,
              weeklyHours: Math.max(1, Number(sub?.classesPerWeek ?? sub?.weeklyHours ?? 4) || 4),
            });
          }
        } else {
          for (const day of cleanedSchedule) {
            const slots = Array.isArray(day?.slots) ? day.slots : [];
            for (const slot of slots) {
              const name = String(slot?.subjectName || '').trim();
              if (!name) continue;
              const code = String(
                slot?.code || name.replace(/[^A-Za-z0-9]/g, '').slice(0, 6).toUpperCase() || 'SUB101',
              )
                .trim()
                .slice(0, 30);
              const key = `${code}:${name.toLowerCase()}`;
              const prev = subjectMap.get(key);
              if (prev) {
                prev.weeklyHours += 1;
              } else {
                subjectMap.set(key, {
                  code,
                  name: name.slice(0, 155),
                  faculty: slot?.faculty ? String(slot.faculty).slice(0, 115) : undefined,
                  room: slot?.room ? String(slot.room).slice(0, 55) : dto.roomNo || undefined,
                  weeklyHours: 1,
                });
              }
            }
          }
        }

        if (subjectMap.size > 0) {
          if (branchKey === cleanBranch) {
            await (this.prisma as any).subjectCatalog.deleteMany({
              where: {
                universityId,
                branch: cleanBranch,
                semester,
                source: 'timetable',
              },
            });
          }
          for (const item of subjectMap.values()) {
            const credits = computeIiitSubjectCredits(
              item.name,
              item.code,
              item.weeklyHours,
            );
            await (this.prisma as any).subjectCatalog.upsert({
              where: {
                universityId_branch_semester_code: {
                  universityId,
                  branch: cleanBranch,
                  semester,
                  code: item.code,
                },
              },
              create: {
                universityId,
                branch: cleanBranch,
                semester,
                code: item.code,
                name: item.name,
                faculty: item.faculty || null,
                room: item.room || null,
                weeklyHours: item.weeklyHours,
                credits,
                source: 'timetable',
              },
              update: {
                name: item.name,
                weeklyHours: item.weeklyHours,
                credits,
                ...(item.faculty ? { faculty: item.faculty } : {}),
                ...(item.room ? { room: item.room } : {}),
              },
            });
          }
        }
      }
    } catch {
      // Non-fatal: timetable itself already persisted cleanly
    }

    return {
      ...saved,
      branch: cleanBranch,
      batch: dto.batch || 'All',
      schedule: sanitizeTimetableDays(saved.schedule),
    };
  }

  // ==========================================
  // EXAMS & PRACTICALS PERSISTENCE
  // ==========================================

  async getExams(universityId: string) {
    if (!universityId) return [];
    try {
      const rows = await (this.prisma as any).exam.findMany({
        where: { universityId },
        orderBy: { createdAt: 'desc' },
      });
      return rows.map((row: any) => ({
        ...row,
        title: cleanAcademicMessageText(row.title) || row.title,
        syllabus: cleanAcademicMessageText(row.syllabus) || row.syllabus,
      }));
    } catch {
      return [];
    }
  }

  async createExam(universityId: string, data: any) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const resolvedAttachmentUrl =
      (await this.cloudStorage?.materializeUrlOrUploadDataUri?.(data.attachmentUrl, {
        domain: 'academics',
        subBucket: 'exams',
        filePrefix: 'exam',
        defaultFileName: data.attachmentName || 'exam-attachment.pdf',
      })) ?? (data.attachmentUrl || null);
    return (this.prisma as any).exam.create({
      data: {
        universityId,
        title: data.title,
        subject: data.subject,
        type: data.type || 'Mid-Sem',
        dateStr: data.dateStr,
        timeStr: data.timeStr || '',
        room: data.room || '',
        seatInfo: data.seatInfo || null,
        syllabus: data.syllabus || '',
        attachmentName: data.attachmentName || null,
        attachmentUrl: resolvedAttachmentUrl || null,
        source: data.source || 'manual',
      },
    });
  }

  async deleteExam(id: string, universityId: string) {
    const res = await (this.prisma as any).exam.deleteMany({
      where: { id, universityId },
    });
    if (!res?.count) throw new NotFoundException('Exam not found.');
    return { deleted: true, id };
  }

  async getPracticals(universityId: string) {
    if (!universityId) return [];
    try {
      return await (this.prisma as any).practical.findMany({
        where: { universityId },
        orderBy: { createdAt: 'desc' },
      });
    } catch {
      return [];
    }
  }

  async createPractical(universityId: string, data: any) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    return (this.prisma as any).practical.create({
      data: {
        universityId,
        title: data.title,
        subject: data.subject,
        labName: data.labName || 'Lab 1',
        faculty: data.faculty || 'Faculty In-Charge',
        dueInDaysText: data.dueInDaysText || 'Due soon',
        dueDateStr: data.dueDateStr || null,
        tags: Array.isArray(data.tags) ? data.tags : ['Lab Manual'],
        attachmentName: data.attachmentName || null,
        attachmentUrl: data.attachmentUrl || null,
        source: data.source || 'manual',
        completed: false,
      },
    });
  }

  async deletePractical(id: string, universityId: string) {
    const res = await (this.prisma as any).practical.deleteMany({
      where: { id, universityId },
    });
    if (!res?.count) throw new NotFoundException('Practical not found.');
    return { deleted: true, id };
  }

  async togglePracticalComplete(id: string, completed: boolean, universityId: string) {
    const result = await (this.prisma as any).practical.updateMany({
      where: { id, universityId },
      data: { completed },
    });
    if (result?.count === 0) {
      throw new NotFoundException('Practical not found in your university workspace.');
    }
    return result;
  }

  // ==========================================
  // ASSIGNMENTS CREATE & NOTES DOWNLOAD COUNT
  // ==========================================

  async createAssignment(universityId: string, authorId: string, dto: CreateAssignmentDto) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const resolvedAttachmentUrl =
      (await this.cloudStorage?.materializeUrlOrUploadDataUri?.(dto.attachmentUrl, {
        domain: 'academics',
        subBucket: 'assignments',
        filePrefix: 'assignment',
        defaultFileName: 'assignment-attachment.pdf',
      })) ?? (dto.attachmentUrl || null);
    return (this.prisma as any).assignment.create({
      data: {
        universityId,
        authorId,
        title: dto.title.trim(),
        subject: dto.subject.trim(),
        dueDate: dto.dueDate.trim(),
        priority: dto.priority || 'Medium',
        description: dto.description?.trim() || '',
        faculty: dto.faculty?.trim() || 'Faculty In-Charge',
        status: dto.status || 'Not Started',
        attachmentUrl: resolvedAttachmentUrl || null,
      },
    });
  }

  async deleteAssignment(id: string, universityId: string) {
    const res = await (this.prisma as any).assignment.deleteMany({
      where: { id, universityId },
    });
    if (!res?.count) throw new NotFoundException('Assignment not found.');
    return { deleted: true, id };
  }

  async incrementNoteDownload(id: string, universityId: string) {
    const existing = await this.prisma.note.findFirst({
      where: { id, universityId },
    });
    if (!existing) {
      throw new NotFoundException('Note not found in your university workspace.');
    }
    return this.prisma.note.update({
      where: { id },
      data: { downloads: { increment: 1 } },
      include: { author: { select: { fullName: true } } },
    });
  }

  // ==========================================
  // PERSONAL STUDENT TASKS (STRICTLY USER-SCOPED)
  // ==========================================

  async getTasks(userId: string, universityId?: string) {
    return (this.prisma as any).studentTask.findMany({
      where: {
        userId,
        ...(universityId ? { universityId } : {}),
      },
      orderBy: [{ isCompleted: 'asc' }, { createdAt: 'desc' }],
    });
  }

  async createTask(userId: string, universityId: string, dto: CreateStudentTaskDto) {
    return (this.prisma as any).studentTask.create({
      data: {
        userId,
        universityId: universityId || 'personal',
        title: dto.title.trim(),
        category: dto.category?.trim() || 'Academic',
        dueDate: dto.dueDate?.trim() || null,
        priority: dto.priority || 'NORMAL',
        isCompleted: false,
      },
    });
  }

  async updateTask(
    id: string,
    userId: string,
    patch: { isCompleted?: boolean; title?: string; priority?: string },
  ) {
    const existing = await (this.prisma as any).studentTask.findFirst({
      where: { id, userId },
    });
    if (!existing) {
      throw new NotFoundException('Task not found.');
    }
    return (this.prisma as any).studentTask.update({
      where: { id },
      data: {
        ...(patch.isCompleted !== undefined && { isCompleted: Boolean(patch.isCompleted) }),
        ...(patch.title !== undefined && { title: patch.title.trim() }),
        ...(patch.priority !== undefined && { priority: patch.priority }),
      },
    });
  }

  async deleteTask(id: string, userId: string) {
    const result = await (this.prisma as any).studentTask.deleteMany({
      where: { id, userId },
    });
    if (!result?.count) {
      throw new NotFoundException('Task not found.');
    }
    return { deleted: true, id };
  }

  // ==========================================
  // CAMPUS COMPLAINTS / HELP DESK
  // ==========================================

  async getComplaints(universityId: string, userId: string, role?: string) {
    if (!universityId) return [];
    const isAdmin = role === 'ADMIN' || role === 'SUPER_ADMIN';
    return this.prisma.complaint.findMany({
      where: isAdmin ? { universityId } : { universityId, authorId: userId },
      include: { author: { select: { fullName: true, email: true } } },
      orderBy: { createdAt: 'desc' },
    });
  }

  async createComplaint(universityId: string, authorId: string, dto: CreateComplaintDto) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    return this.prisma.complaint.create({
      data: {
        universityId,
        authorId,
        title: dto.title.trim(),
        description: dto.description.trim(),
        category: dto.category.trim(),
      },
      include: { author: { select: { fullName: true, email: true } } },
    });
  }

  async updateComplaintStatus(
    id: string,
    universityId: string,
    status: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED',
  ) {
    const existing = await this.prisma.complaint.findFirst({
      where: { id, universityId },
    });
    if (!existing) {
      throw new NotFoundException('Complaint not found in your university workspace.');
    }
    return this.prisma.complaint.update({
      where: { id },
      data: { status },
      include: { author: { select: { fullName: true, email: true } } },
    });
  }

  // ==========================================
  // FACULTY & LOST-FOUND WRITES + SUMMARY
  // ==========================================

  async createFaculty(universityId: string, dto: CreateFacultyDto) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    return this.prisma.facultyMember.create({
      data: {
        universityId,
        name: dto.name.trim(),
        department: dto.department.trim(),
        cabin: dto.cabin?.trim() || 'Main Block',
        officeHours: dto.officeHours?.trim() || 'By appointment',
        email: dto.email?.trim() || '',
      },
    });
  }

  async createLostFound(universityId: string, dto: CreateLostFoundDto) {
    if (!universityId) {
      throw new BadRequestException('Institutional university workspace required.');
    }
    const today = new Date().toLocaleDateString('en-US', {
      month: 'short',
      day: 'numeric',
    });
    return this.prisma.lostFoundItem.create({
      data: {
        universityId,
        title: dto.title.trim(),
        location: dto.location.trim(),
        status: dto.status || 'Found',
        reportedDate: dto.reportedDate?.trim() || today,
      },
    });
  }

  async updateLostFoundStatus(
    id: string,
    universityId: string,
    status: 'Found' | 'Lost' | 'Claimed',
  ) {
    const existing = await this.prisma.lostFoundItem.findFirst({
      where: { id, universityId },
    });
    if (!existing) {
      throw new NotFoundException('Lost & Found item not found in your university workspace.');
    }
    return this.prisma.lostFoundItem.update({
      where: { id },
      data: { status },
    });
  }

  async getStudentSummary(universityId: string, userId: string) {
    if (!universityId) {
      const openTasksCount = await (this.prisma as any).studentTask.count({
        where: { userId, isCompleted: false },
      });
      return {
        avgAttendance: 100,
        coursesTracked: 0,
        pendingAssignments: 0,
        openTasks: openTasksCount,
        upcomingExams: 0,
        pendingPracticals: 0,
        totalNotices: 0,
        totalEvents: 0,
        openComplaints: 0,
      };
    }

    const [
      attendance,
      assignmentsCount,
      openTasksCount,
      examsCount,
      practicalsPendingCount,
      noticesCount,
      eventsCount,
      openComplaintsCount,
    ] = await Promise.all([
      (this.prisma as any).attendanceRecord.findMany({
        where: { universityId, studentId: userId },
      }),
      (this.prisma as any).assignment.count({
        where: { universityId, status: { not: 'Submitted' } },
      }),
      (this.prisma as any).studentTask.count({
        where: { userId, isCompleted: false },
      }),
      (this.prisma as any).exam.count({ where: { universityId } }),
      (this.prisma as any).practical.count({
        where: { universityId, completed: false },
      }),
      (this.prisma as any).notice.count({ where: { universityId } }),
      (this.prisma as any).campusEvent.count({ where: { universityId } }),
      this.prisma.complaint.count({
        where: { universityId, authorId: userId, status: { not: 'RESOLVED' } },
      }),
    ]);

    const attList = Array.isArray(attendance) ? attendance : [];
    const totalAttended = attList.reduce((acc, r) => acc + (r.attended || 0), 0);
    const totalClasses = attList.reduce((acc, r) => acc + (r.totalClasses || 0), 0);
    const avgAttendance =
      totalClasses > 0 ? Math.round((totalAttended / totalClasses) * 100) : 100;

    return {
      avgAttendance,
      coursesTracked: attList.length,
      pendingAssignments: assignmentsCount,
      openTasks: openTasksCount,
      upcomingExams: examsCount,
      pendingPracticals: practicalsPendingCount,
      totalNotices: noticesCount,
      totalEvents: eventsCount,
      openComplaints: openComplaintsCount,
    };
  }
}