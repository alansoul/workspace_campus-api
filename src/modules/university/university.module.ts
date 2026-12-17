/**
 * @file university.module.ts
 * @description Wires together the NestJS controllers, services, and auth guards for campus academics and university administration in Northstar Campus.
 * @architecture Feature module importing `IamModule` for authentication/JWT support, exposing `UniversityController` and `AdminController`, backed by Prisma (`PrismaService`) and optional cloud object storage (`CloudStorageService`), and exporting core university and email-sync services for other modules.
 */

import { Module } from '@nestjs/common';
import { UniversityController } from './controllers/university.controller.js';
import { AdminController } from './controllers/admin.controller.js';
import { UniversityService } from './services/university.service.js';
import { CampusEmailSyncService } from './services/campus-email-sync.service.js';
import { AcademicSyncProfileService } from './services/academic-sync-profile.service.js';
import { UniversityNoticeSearchStore } from './stores/university-notice-search.store.js';
import { PrismaService } from '../../prisma.service.js';
import { PasswordService } from '../iam/services/password.service.js';
import { OtpService } from '../iam/services/otp.service.js';
import { MailService } from '../iam/services/mail.service.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { RolesGuard } from '../iam/guards/roles.guard.js';
import { IamModule } from '../iam/iam.module.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';

/**
 * NestJS module bundling university workspace features (onboarding, timetables,
 * notices, events, attendance, coursework, complaints, and campus email syncing).
 */
@Module({
  // Import IAM module so JWT signing and auth utilities are available
  imports: [IamModule],
  // HTTP route handlers for student/campus endpoints and admin endpoints
  controllers: [UniversityController, AdminController],
  // Services, database client, storage helper, and IAM guards registered for DI
  providers: [
    UniversityNoticeSearchStore,
    UniversityService,
    CampusEmailSyncService,
    AcademicSyncProfileService,
    CloudStorageService,
    PrismaService,
    PasswordService,
    OtpService,
    MailService,
    JwtAuthGuard,
    RolesGuard,
  ],
  // Expose university and sync services to other feature modules
  exports: [
    UniversityService,
    CampusEmailSyncService,
    AcademicSyncProfileService,
    UniversityNoticeSearchStore,
  ],
})
export class UniversityModule {}