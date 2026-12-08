import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { CircleModule } from '../circle/circle.module.js';
import { IamModule } from '../iam/iam.module.js';
import { UniversityModule } from '../university/university.module.js';
import { McpController } from './mcp.controller.js';
import { McpService } from './mcp.service.js';

@Module({
  imports: [IamModule, UniversityModule, CircleModule],
  controllers: [McpController],
  providers: [McpService, PrismaService],
  exports: [McpService],
})
export class McpModule {}
