import { Module } from '@nestjs/common';
import { UniversityController } from './controllers/university.controller.js';
import { AdminController } from './controllers/admin.controller.js';
import { UniversityService } from './services/university.service.js';
import { CampusEmailSyncService } from './services/campus-email-sync.service.js';
import { AcademicSyncProfileService } from './services/academic-sync-profile.service.js';
import { PrismaService } from '../../prisma.service.js';
import { PasswordService } from '../iam/services/password.service.js';
import { OtpService } from '../iam/services/otp.service.js';
import { MailService } from '../iam/services/mail.service.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import { RolesGuard } from '../iam/guards/roles.guard.js';
import { IamModule } from '../iam/iam.module.js';
import { CloudStorageService } from '../../common/storage/cloud-storage.service.js';

@Module({
  imports: [IamModule],
  controllers: [UniversityController, AdminController],
  providers: [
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
  exports: [UniversityService, CampusEmailSyncService, AcademicSyncProfileService],
})
export class UniversityModule {}