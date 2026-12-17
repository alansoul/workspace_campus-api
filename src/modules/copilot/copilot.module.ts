/**
 * @file copilot.module.ts
 * @description Registers the AI Copilot NestJS module in Northstar Campus.
 * @architecture Imports IamModule for JWT authentication guards, mounts CopilotController
 *   under `/copilot`, provides CopilotService and PrismaService, and exports CopilotService.
 */
import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { CopilotController } from './controllers/copilot.controller.js';
import { CopilotService } from './services/copilot.service.js';
import { PrismaService } from '../../prisma.service.js';

/**
 * NestJS module bundling the Copilot HTTP endpoints, AI orchestration service, and database access.
 */
@Module({
  imports: [IamModule],
  controllers: [CopilotController],
  providers: [CopilotService, PrismaService],
  exports: [CopilotService],
})
export class CopilotModule {}
