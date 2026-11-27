import { Module } from '@nestjs/common';
import { IamModule } from '../iam/iam.module.js';
import { AiController } from './controllers/ai.controller.js';
import { AiService } from './services/ai.service.js';
import { PrismaService } from '../../prisma.service.js';

@Module({
  imports: [IamModule],
  controllers: [AiController],
  providers: [AiService, PrismaService],
  exports: [AiService],
})
export class AiModule {}
