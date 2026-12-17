// campus-api/src/modules/university/dto/university.dto.ts
/**
 * @file university.dto.ts
 * @description Data Transfer Objects (DTOs) with `class-validator` rules for all university API request payloads.
 * @architecture Used by NestJS validation pipes on routes in `UniversityController` (`/university` and `/universities`) before data reaches service and Prisma layers.
 */
import {
  ArrayNotEmpty,
  IsArray,
  IsBoolean,
  IsEmail,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsNumber,
  IsObject,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  MinLength,
} from 'class-validator';

/**
 * Payload for `POST /university/request-otp` to send a 6-digit verification code to an institutional email.
 */
export class RequestUniversityOtpDto {
  /** Institutional email address that will receive the verification OTP. */
  @IsEmail({}, { message: 'Must be a valid institutional email address.' })
  @IsNotEmpty()
  @MaxLength(255)
  email!: string;

  /** List of campus email domains (e.g. `['iiitnr.edu.in']`) to associate with the university. */
  @IsArray()
  @IsString({ each: true })
  @ArrayNotEmpty({ message: 'At least one campus domain must be specified.' })
  domains!: string[];
}

/**
 * Payload for `POST /university/claim` to verify the OTP and provision a new university workspace and admin account.
 */
export class ClaimUniversityDto {
  @IsString()
  @IsNotEmpty()
  @MinLength(3)
  @MaxLength(150)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(20)
  shortCode!: string;

  @IsArray()
  @IsString({ each: true })
  @ArrayNotEmpty({ message: 'At least one campus domain must be claimed.' })
  domains!: string[];

  @IsString()
  @IsNotEmpty()
  @MinLength(2)
  @MaxLength(100)
  contactName!: string;

  @IsEmail({}, { message: 'Must be a valid institutional contact email.' })
  @MaxLength(255)
  contactEmail!: string;

  @IsString()
  @MinLength(8, { message: 'Password must be at least 8 characters long.' })
  @MaxLength(128, { message: 'Password must not exceed 128 characters.' })
  password!: string;

  /** Six-digit numeric OTP sent via `request-otp`. */
  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;
}

/**
 * Payload for `POST /university/notes` to publish a shared study note resource.
 */
export class CreateNoteDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  subject!: string;

  @IsInt()
  @Min(1)
  semester!: number;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  branch!: string;

  /** Publicly reachable HTTP or HTTPS URL pointing to the uploaded note file. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @Matches(/^https?:\/\//i, { message: 'fileUrl must be a valid HTTP or HTTPS URL.' })
  fileUrl!: string;
}

/**
 * Payload for `POST /university/questions` to post a new academic Q&A forum thread.
 */
export class CreateQuestionDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  subject!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(5000)
  description!: string;
}

/**
 * Payload for `POST /university/exams` to add an upcoming exam schedule entry.
 */
export class CreateExamDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  subject!: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  type?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  dateStr!: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  timeStr?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  room?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  syllabus?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  seatInfo?: string;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  attachmentName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  attachmentUrl?: string;
}

/**
 * Payload for `POST /university/practicals` to record a lab practical and its due details.
 */
export class CreatePracticalDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  subject!: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  labName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  faculty?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  dueInDaysText?: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  dueDateStr?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  tags?: string[];

  @IsBoolean()
  @IsOptional()
  completed?: boolean;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  attachmentName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  attachmentUrl?: string;
}

/**
 * Payload for `POST /university/assignments` to create a coursework assignment.
 */
export class CreateAssignmentDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  subject!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  dueDate!: string;

  @IsString()
  @IsOptional()
  @IsIn(['High', 'Medium', 'Low'])
  priority?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  faculty?: string;

  @IsString()
  @IsOptional()
  @IsIn(['Not Started', 'In Progress', 'Submitted', 'Overdue'])
  status?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  attachmentUrl?: string;
}

/**
 * Payload for `POST /university/tasks` to add a personal student to-do task.
 */
export class CreateStudentTaskDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  category?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  dueDate?: string;

  @IsString()
  @IsOptional()
  @IsIn(['HIGH', 'NORMAL', 'LOW'])
  priority?: string;
}

/**
 * Payload for `POST /university/complaints` to submit a hostel, mess, or academic complaint.
 */
export class CreateComplaintDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(3000)
  description!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  category!: string;
}

/**
 * Payload for `POST /university/faculty` to manually add a faculty member to the directory.
 */
export class CreateFacultyDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  name!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  department!: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  cabin?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  officeHours?: string;

  @IsString()
  @IsOptional()
  @MaxLength(255)
  email?: string;
}

/**
 * Payload for `POST /university/lost-found` to report a lost or found campus item.
 */
export class CreateLostFoundDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  title!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(150)
  location!: string;

  @IsString()
  @IsOptional()
  @IsIn(['Found', 'Lost', 'Claimed'])
  status?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  reportedDate?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  category?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  description?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  photoUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  reporterName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  reporterContact?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  reporterDetails?: string;
}

/**
 * Payload for `POST /university/subjects` to create a subject in the branch/semester catalog.
 */
export class CreateSubjectDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(30)
  code!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(160)
  name!: string;

  @IsString()
  @IsOptional()
  @MaxLength(50)
  branch?: string;

  @IsInt()
  @Min(1)
  @Max(12)
  @IsOptional()
  semester?: number;

  @IsInt()
  @Min(0)
  @Max(12)
  @IsOptional()
  credits?: number;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  faculty?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  room?: string;

  @IsInt()
  @Min(1)
  @Max(24)
  @IsOptional()
  weeklyHours?: number;

  @IsInt()
  @Min(1)
  @Max(20)
  @IsOptional()
  syllabusTotal?: number;

  @IsInt()
  @Min(0)
  @Max(20)
  @IsOptional()
  syllabusDone?: number;
}

/**
 * Payload for `PATCH /university/subjects/:id` to partially update a subject's metadata or syllabus progress.
 */
export class UpdateSubjectDto {
  @IsString()
  @IsOptional()
  @MaxLength(160)
  name?: string;

  @IsInt()
  @Min(0)
  @Max(12)
  @IsOptional()
  credits?: number;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  faculty?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  room?: string;

  @IsInt()
  @Min(1)
  @Max(24)
  @IsOptional()
  weeklyHours?: number;

  @IsInt()
  @Min(1)
  @Max(20)
  @IsOptional()
  syllabusTotal?: number;

  @IsInt()
  @Min(0)
  @Max(20)
  @IsOptional()
  syllabusDone?: number;
}

/**
 * Payload for `POST /university/whatsapp/parse-and-sync` to parse exported WhatsApp chat text
 * and optionally preview or restrict syncing to chosen groups.
 */
export class WhatsAppSelectiveSyncDto {
  /** Raw exported WhatsApp `.txt` chat transcript (up to 250,000 characters). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(250000)
  rawText!: string;

  /** Optional group names to include; when omitted, all detected groups may be processed. */
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  selectedGroups?: string[];

  /** When true, returns parsed previews without writing notices/events to the database. */
  @IsBoolean()
  @IsOptional()
  previewOnly?: boolean;
}

/**
 * Payload for `POST /university/assets/upload` to persist a base64-encoded image or PDF asset.
 */
export class UploadUniversityAssetDto {
  /** Asset category controlling storage bucket/validation rules. */
  @IsString()
  @IsIn([
    'lost_found_photo',
    'student_id_front',
    'student_id_back',
    'student_resume',
    'student_avatar',
    'student_banner',
    'portfolio_screenshot',
    'academic_pdf',
  ])
  kind!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  fileName!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  mimeType!: string;

  /** Raw base64-encoded file bytes (or data URL) to store. */
  @IsString()
  @IsNotEmpty()
  base64Data!: string;
}

/**
 * Partial update payload for `PATCH`/`PUT /university/student-profile/me`, covering personal info,
 * academic details, verification URLs, skills, portfolio, experience, achievements, social links,
 * career preferences, and privacy toggles.
 */
export class UpdateStudentProfileDto {
  // 1. Personal Info
  @IsString()
  @IsOptional()
  @MaxLength(120)
  fullName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  avatarUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  coverBannerUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  bannerPreset?: string;

  @IsString()
  @IsOptional()
  @MaxLength(180)
  headline?: string;

  @IsString()
  @IsOptional()
  @MaxLength(2000)
  bio?: string;

  @IsString()
  @IsOptional()
  @MaxLength(40)
  phone?: string;

  @IsString()
  @IsOptional()
  @MaxLength(160)
  personalEmail?: string;

  @IsString()
  @IsOptional()
  @MaxLength(400)
  address?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  city?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  state?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  country?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  languages?: string[];

  // 2. Academic Details
  @IsString()
  @IsOptional()
  @MaxLength(160)
  universityName?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  department?: string;

  @IsString()
  @IsOptional()
  @MaxLength(100)
  degree?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  branch?: string;

  @IsInt()
  @Min(1)
  @Max(12)
  @IsOptional()
  semester?: number;

  @IsString()
  @IsOptional()
  @MaxLength(40)
  academicYear?: string;

  @IsString()
  @IsOptional()
  @MaxLength(40)
  section?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  enrollmentNumber?: string;

  @IsInt()
  @Min(1990)
  @Max(2040)
  @IsOptional()
  admissionYear?: number;

  @IsInt()
  @Min(1990)
  @Max(2045)
  @IsOptional()
  graduationYear?: number;

  @IsNumber()
  @Min(0)
  @Max(10)
  @IsOptional()
  cgpa?: number;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  facultyMentor?: string;

  // 3. Verification URLs (private)
  @IsString()
  @IsOptional()
  @MaxLength(500)
  idCardFrontUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  idCardBackUrl?: string;

  // 4. Skills
  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  skills?: string[];

  /** Structured skills/proficiency map stored as JSON. */
  @IsObject()
  @IsOptional()
  skillsJson?: Record<string, unknown>;

  // 5. Portfolio
  /** Array of portfolio project items stored as JSON. */
  @IsArray()
  @IsOptional()
  portfolioJson?: Array<Record<string, unknown>>;

  // 6. Experience
  /** Array of internship/work experience records stored as JSON. */
  @IsArray()
  @IsOptional()
  experienceJson?: Array<Record<string, unknown>>;

  // 7. Achievements
  /** Array of awards, certifications, or hackathon records stored as JSON. */
  @IsArray()
  @IsOptional()
  achievementsJson?: Array<Record<string, unknown>>;

  // 8. Social Links
  /** Map of social/developer profile URLs (e.g. GitHub, LinkedIn) stored as JSON. */
  @IsObject()
  @IsOptional()
  socialLinksJson?: Record<string, unknown>;

  // 9. Career
  @IsString()
  @IsOptional()
  @MaxLength(500)
  resumeUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(180)
  resumeFileName?: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  careerInterests?: string[];

  /** Structured job/internship preference filters stored as JSON. */
  @IsObject()
  @IsOptional()
  jobPreferencesJson?: Record<string, unknown>;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  availability?: string;

  // 10. Privacy & Security
  /** Controls who can view this student's profile (`PUBLIC`, `CAMPUS_ONLY`, or `PRIVATE`). */
  @IsString()
  @IsOptional()
  @IsIn(['PUBLIC', 'CAMPUS_ONLY', 'PRIVATE'])
  profileVisibility?: string;

  @IsBoolean()
  @IsOptional()
  showContactDetails?: boolean;

  @IsBoolean()
  @IsOptional()
  showAddress?: boolean;

  @IsBoolean()
  @IsOptional()
  showAcademicDetails?: boolean;

  @IsBoolean()
  @IsOptional()
  showCgpa?: boolean;

  @IsBoolean()
  @IsOptional()
  allowResumeDownload?: boolean;

  @IsBoolean()
  @IsOptional()
  allowPublicPreview?: boolean;
}

/**
 * Payload for `POST /university/student-profile/verification/submit` to upload student ID card proof for verification.
 */
export class SubmitStudentVerificationDto {
  @IsString()
  @IsOptional()
  @MaxLength(500)
  idCardFrontUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(500)
  idCardBackUrl?: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  enrollmentNumber?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  fullName?: string;
}

/**
 * Optional filter payload for `POST /university/drive-sync/run` targeting a specific branch and semester.
 */
export class RunDriveSyncDto {
  @IsString()
  @IsOptional()
  @MaxLength(60)
  branch?: string;

  @IsInt()
  @Min(1)
  @Max(12)
  @IsOptional()
  semester?: number;
}

/**
 * Optional request body for `POST /university/email-sync/run`.
 */
export class SyncCampusEmailsDto {
  @IsArray()
  @IsOptional()
  emails?: unknown[];
}

/**
 * Payload for `POST /university/notices` to publish a campus announcement.
 */
export class CreateNoticeDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  category?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(4000)
  summary!: string;

  @IsBoolean()
  @IsOptional()
  isImportant?: boolean;
}

/**
 * Payload for `POST /university/events` to create a campus event listing.
 */
export class CreateCampusEventDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  title!: string;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  category?: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  description!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  dateTimeStr!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(180)
  venue!: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  organizer?: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  organizerContact?: string;
}

/**
 * Payload for `POST /university/events/:id/interest` to toggle event RSVP/interest state.
 */
export class ToggleEventInterestDto {
  @IsBoolean()
  interested!: boolean;
}

/**
 * Payload for `PATCH /university/assignments/:id/status` to update coursework progress.
 */
export class UpdateAssignmentStatusDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['Not Started', 'In Progress', 'Submitted', 'Overdue'])
  status!: string;
}

/**
 * Payload for `POST /university/attendance/log` to record one attended or missed lecture.
 */
export class LogAttendanceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  subjectName!: string;

  @IsBoolean()
  attended!: boolean;
}

/**
 * Payload for `POST /university/attendance/adjust` to directly set attended and total class counts.
 */
export class AdjustAttendanceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  subjectName!: string;

  @IsInt()
  @Min(0)
  attended!: number;

  @IsInt()
  @Min(0)
  total!: number;
}

/**
 * Payload for `POST /university/timetable` to persist a branch/semester timetable grid and optional subject catalog entries.
 */
export class SaveTimetableDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(60)
  branch!: string;

  @IsInt()
  @Min(1)
  @Max(12)
  semester!: number;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  batch?: string;

  /** Array of weekday schedule objects containing time slots. */
  @IsArray()
  schedule!: unknown[];

  @IsString()
  @IsOptional()
  @MaxLength(80)
  roomNo?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  effectiveDate?: string;

  /** Optional list of parsed/derived subject objects associated with this timetable. */
  @IsArray()
  @IsOptional()
  subjects?: unknown[];

  @IsString()
  @IsOptional()
  @MaxLength(80)
  universityId?: string | null;
}

/**
 * Payload for `POST /university/timetable/parse-document` containing a base64-encoded timetable PDF or image for AI extraction.
 */
export class ParseTimetableDocumentDto {
  /** Base64 string (with or without `data:...;base64,` prefix) of the uploaded timetable file. */
  @IsString()
  @IsNotEmpty()
  fileBase64!: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  mimeType?: string;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  branch?: string;

  @IsInt()
  @Min(1)
  @Max(12)
  @IsOptional()
  semester?: number;

  @IsString()
  @IsOptional()
  @MaxLength(60)
  batch?: string;
}

/**
 * Payload for `POST /university/faculty/auto-extract` containing a base64-encoded faculty directory document for AI parsing.
 */
export class AutoExtractFacultyDto {
  /** Base64 string (with or without `data:...;base64,` prefix) of the faculty roster image or PDF. */
  @IsString()
  @IsNotEmpty()
  fileBase64!: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  mimeType?: string;
}

/**
 * Payload for `PATCH /university/practicals/:id/complete` to toggle practical completion state.
 */
export class TogglePracticalCompleteDto {
  @IsBoolean()
  completed!: boolean;
}

/**
 * Payload for `PATCH /university/tasks/:id` to modify a personal student task.
 */
export class UpdateStudentTaskDto {
  @IsBoolean()
  @IsOptional()
  isCompleted?: boolean;

  @IsString()
  @IsOptional()
  @MaxLength(200)
  title?: string;

  @IsString()
  @IsOptional()
  @IsIn(['High', 'Medium', 'Low'])
  priority?: string;
}

/**
 * Payload for `PATCH /university/complaints/:id/status` to update complaint workflow status.
 */
export class UpdateComplaintStatusDto {
  @IsString()
  @IsIn(['PENDING', 'UNDER_REVIEW', 'RESOLVED'])
  status!: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED';
}

/**
 * Payload for `PATCH /university/lost-found/:id/status` to mark an item as Found, Lost, or Claimed.
 */
export class UpdateLostFoundStatusDto {
  @IsString()
  @IsIn(['Found', 'Lost', 'Claimed'])
  status!: 'Found' | 'Lost' | 'Claimed';

  /** Optional display name of the person who claimed the item when `status` is `'Claimed'`. */
  @IsString()
  @IsOptional()
  @MaxLength(120)
  claimedByName?: string;
}