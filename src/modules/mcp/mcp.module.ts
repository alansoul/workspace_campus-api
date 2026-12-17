/**
 * @file mcp.module.ts
 * @description Registers the NestJS module for Model Context Protocol (MCP) connectors and tool execution in Northstar Campus.
 * @architecture Imports IamModule (JWT guards), UniversityModule (Gmail sync), and CircleModule (Circle events & chat search), wires McpController and McpService with PrismaService, and exports McpService.
 */
import { Module } from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { CircleModule } from '../circle/circle.module.js';
import { IamModule } from '../iam/iam.module.js';
import { UniversityModule } from '../university/university.module.js';
import { McpController } from './mcp.controller.js';
import { McpService } from './mcp.service.js';

/**
 * NestJS module bundling MCP connector management and tool execution endpoints.
 */
@Module({
  imports: [IamModule, UniversityModule, CircleModule],
  controllers: [McpController],
  providers: [McpService, PrismaService],
  exports: [McpService],
})
export class McpModule {}
