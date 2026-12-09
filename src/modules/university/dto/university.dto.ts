// campus-api/src/modules/university/dto/university.dto.ts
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

export class RequestUniversityOtpDto {
  @IsEmail({}, { message: 'Must be a valid institutional email address.' })
  @IsNotEmpty()
  @MaxLength(255)
  email!: string;

  @IsArray()
  @IsString({ each: true })
  @ArrayNotEmpty({ message: 'At least one campus domain must be specified.' })
  domains!: string[];
}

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

  @IsString()
  @Matches(/^\d{6}$/, { message: 'OTP must be exactly 6 numeric digits.' })
  otp!: string;
}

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

  @IsString()
  @IsNotEmpty()
  @MaxLength(500)
  @Matches(/^https?:\/\//i, { message: 'fileUrl must be a valid HTTP or HTTPS URL.' })
  fileUrl!: string;
}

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

export class WhatsAppSelectiveSyncDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(250000)
  rawText!: string;

  @IsArray()
  @IsString({ each: true })
  @IsOptional()
  selectedGroups?: string[];

  @IsBoolean()
  @IsOptional()
  previewOnly?: boolean;
}

export class UploadUniversityAssetDto {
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

  @IsString()
  @IsNotEmpty()
  base64Data!: string;
}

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

  @IsObject()
  @IsOptional()
  skillsJson?: Record<string, unknown>;

  // 5. Portfolio
  @IsArray()
  @IsOptional()
  portfolioJson?: Array<Record<string, unknown>>;

  // 6. Experience
  @IsArray()
  @IsOptional()
  experienceJson?: Array<Record<string, unknown>>;

  // 7. Achievements
  @IsArray()
  @IsOptional()
  achievementsJson?: Array<Record<string, unknown>>;

  // 8. Social Links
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

  @IsObject()
  @IsOptional()
  jobPreferencesJson?: Record<string, unknown>;

  @IsString()
  @IsOptional()
  @MaxLength(80)
  availability?: string;

  // 10. Privacy & Security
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

export class SyncCampusEmailsDto {
  @IsArray()
  @IsOptional()
  emails?: unknown[];
}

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

export class ToggleEventInterestDto {
  @IsBoolean()
  interested!: boolean;
}

export class UpdateAssignmentStatusDto {
  @IsString()
  @IsNotEmpty()
  @IsIn(['Not Started', 'In Progress', 'Submitted', 'Overdue'])
  status!: string;
}

export class LogAttendanceDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  subjectName!: string;

  @IsBoolean()
  attended!: boolean;
}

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

  @IsArray()
  @IsOptional()
  subjects?: unknown[];

  @IsString()
  @IsOptional()
  @MaxLength(80)
  universityId?: string | null;
}

export class ParseTimetableDocumentDto {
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

export class AutoExtractFacultyDto {
  @IsString()
  @IsNotEmpty()
  fileBase64!: string;

  @IsString()
  @IsOptional()
  @MaxLength(120)
  mimeType?: string;
}

export class TogglePracticalCompleteDto {
  @IsBoolean()
  completed!: boolean;
}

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

export class UpdateComplaintStatusDto {
  @IsString()
  @IsIn(['PENDING', 'UNDER_REVIEW', 'RESOLVED'])
  status!: 'PENDING' | 'UNDER_REVIEW' | 'RESOLVED';
}

export class UpdateLostFoundStatusDto {
  @IsString()
  @IsIn(['Found', 'Lost', 'Claimed'])
  status!: 'Found' | 'Lost' | 'Claimed';

  @IsString()
  @IsOptional()
  @MaxLength(120)
  claimedByName?: string;
}