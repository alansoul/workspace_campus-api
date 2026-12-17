/**
 * @file ai.module.ts
 * @description NestJS feature module that wires up Campus AI chat, API key validation, and capability discovery.
 * @architecture Imports IamModule for JWT authentication guards, mounts AiController on `/ai`,
 * provides and exports AiService, and provides PrismaService within the module scope.
 */
import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { AiController } from './controllers/ai.controller.js';
import { AiService } from './services/ai.service.js';
import { PrismaService } from '../../prisma.service.js';

/**
 * Registers the AI HTTP controller and service providers for Northstar Campus.
 */
@Module({
  // Why: IamModule exports JWT/auth infrastructure required by @UseGuards(JwtAuthGuard) in AiController.
  imports: [IamModule],
  // HTTP endpoints served under the `/ai` route prefix.
  controllers: [AiController],
  // Services instantiated by NestJS dependency injection for this module.
  providers: [AiService, PrismaService],
  // Expose AiService so other feature modules can reuse AI chat or key checks.
  exports: [AiService],
})
export class AiModule {}
