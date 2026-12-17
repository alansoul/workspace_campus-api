/**
 * @file iam.module.ts
 * @description NestJS feature module for Identity and Access Management (authentication, OTPs, OAuth, sessions, and guards).
 * @architecture Imported by `AppModule`; exports `AuthService`, `MailService`, `TurnstileService`, and auth/role guards globally via `JwtModule`.
 */
import { Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { PassportModule } from '@nestjs/passport';
import { AuthController } from './controllers/auth.controller.js';
import { AuthService } from './services/auth.service.js';
import { PasswordService } from './services/password.service.js';
import { OtpService } from './services/otp.service.js';
import { MailService } from './services/mail.service.js';
import { TurnstileService } from './services/turnstile.service.js';
import { JwtAuthGuard } from './guards/jwt-auth.guard.js';
import { OptionalJwtAuthGuard } from './guards/optional-jwt-auth.guard.js';
import { RolesGuard } from './guards/roles.guard.js';
import { GoogleAuthGuard } from './guards/google-auth.guard.js';
import { GoogleStrategy } from './strategies/google.strategy.js';
import { PrismaService } from '../../prisma.service.js';

// Why: Fail closed on startup in production if JWT_SECRET is missing, while allowing a dev-only fallback locally.
const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret && process.env.NODE_ENV === 'production') {
  throw new Error('FATAL: JWT_SECRET environment variable is missing in production mode.');
}

/**
 * Configures Passport (Google OAuth), global JWT signing/verification, and all IAM controllers, services, and guards.
 */
@Module({
  imports: [
    PassportModule.register({ defaultStrategy: 'google' }),
    JwtModule.register({
      global: true,
      secret: jwtSecret || 'dev-only-secret-do-not-use-in-prod',
      signOptions: { expiresIn: '7d' },
    }),
  ],
  controllers: [AuthController],
  providers: [
    AuthService,
    PasswordService,
    OtpService,
    MailService,
    TurnstileService,
    JwtAuthGuard,
    OptionalJwtAuthGuard,
    RolesGuard,
    GoogleAuthGuard,
    GoogleStrategy,
    PrismaService,
  ],
  exports: [
    AuthService,
    MailService,
    TurnstileService,
    JwtAuthGuard,
    OptionalJwtAuthGuard,
    RolesGuard,
  ],
})
export class IamModule {}