import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatModule } from '../chat/chat.module.js';
import { IamModule } from '../iam/iam.module.js';
import { CircleController } from './circle.controller.js';
import { CircleService } from './circle.service.js';

@Module({
  imports: [IamModule, ChatModule],
  controllers: [CircleController],
  providers: [CircleService, PrismaService],
  exports: [CircleService],
})
export class CircleModule {}
