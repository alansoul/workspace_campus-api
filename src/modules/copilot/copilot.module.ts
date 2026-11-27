import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { CopilotController } from './controllers/copilot.controller.js';
import { CopilotService } from './services/copilot.service.js';
import { PrismaService } from '../../prisma.service.js';

@Module({
  imports: [IamModule],
  controllers: [CopilotController],
  providers: [CopilotService, PrismaService],
  exports: [CopilotService],
})
export class CopilotModule {}
