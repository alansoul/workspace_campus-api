import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { ChatModule } from '../chat/chat.module.js';
import { IamModule } from '../iam/iam.module.js';
import { CircleCallsController } from './circle-calls.controller.js';
import { CircleCallsService } from './circle-calls.service.js';
import { CircleController } from './circle.controller.js';
import { CircleService } from './circle.service.js';

@Module({
  imports: [IamModule, ChatModule],
  controllers: [CircleController, CircleCallsController],
  providers: [CircleService, CircleCallsService, PrismaService],
  exports: [CircleService, CircleCallsService],
})
export class CircleModule {}
