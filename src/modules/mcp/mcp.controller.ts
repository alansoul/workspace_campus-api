import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { CurrentUser } from '../iam/decorators/current-user.decorator.js';
import type { AuthenticatedUser } from '../iam/guards/jwt-auth.guard.js';
import { JwtAuthGuard } from '../iam/guards/jwt-auth.guard.js';
import {
  ConnectGithubTokenDto,
  CreateGithubIssueDto,
  ExecuteMcpToolDto,
} from './mcp.dto.js';
import { McpService } from './mcp.service.js';

@Controller('mcp')
export class McpController {
  constructor(private readonly mcpService: McpService) {}

  @Get('connectors')
  @UseGuards(JwtAuthGuard)
  getConnectors(@CurrentUser() user: AuthenticatedUser) {
    return this.mcpService.getConnectorsOverview(user.sub);
  }

  @Get('github/connect-url')
  @UseGuards(JwtAuthGuard)
  getGithubConnectUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Query('returnTo') returnTo?: string,
  ) {
    return this.mcpService.getGithubConnectUrl(user.sub, returnTo);
  }

  @Get('github/callback')
  async handleGithubCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    const { returnTo } = await this.mcpService.handleGithubCallback(code, state);

    if (returnTo === 'mobile' || returnTo === 'desktop') {
      return res
        .status(200)
        .type('html')
        .send(
          `<!doctype html><html><body style="font-family:system-ui,sans-serif;text-align:center;padding:48px;background:#0f172a;color:#fff">` +
            `<h2>GitHub MCP Connected</h2>` +
            `<p style="color:#cbd5e1">You can now close this browser tab and return to the Northstar app.</p>` +
            `<p style="margin-top:20px"><a href="northstar://auth/callback?github_connected=true" style="display:inline-block;padding:12px 20px;background:#059669;color:#fff;border-radius:10px;text-decoration:none;font-weight:700">Return to Northstar App</a></p>` +
            `</body></html>`,
        );
    }

    let frontendUrl = process.env.FRONTEND_URL || 'https://workspace-campus-web.vercel.app';
    if (!frontendUrl.startsWith('http://') && !frontendUrl.startsWith('https://')) {
      frontendUrl = `https://${frontendUrl}`;
    }
    frontendUrl = frontendUrl.replace(/\/+$/, '');
    if (returnTo === 'chat') {
      return res.redirect(`${frontendUrl}/chat?github_connected=true`);
    }
    return res.redirect(`${frontendUrl}/academics?github_connected=true`);
  }

  @Post('github/token')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  connectGithubToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ConnectGithubTokenDto,
  ) {
    return this.mcpService.saveGithubTokenConnection(user.sub, dto.token);
  }

  @Delete('github')
  @UseGuards(JwtAuthGuard)
  disconnectGithub(@CurrentUser() user: AuthenticatedUser) {
    return this.mcpService.disconnectGithub(user.sub);
  }

  @Get('github/repos')
  @UseGuards(JwtAuthGuard)
  listGithubRepos(
    @CurrentUser() user: AuthenticatedUser,
    @Query('limit') limit?: string,
  ) {
    const parsedLimit = limit ? Number.parseInt(limit, 10) : 15;
    return this.mcpService.listGithubRepos(
      user.sub,
      Number.isFinite(parsedLimit) ? parsedLimit : 15,
    );
  }

  @Get('github/notifications')
  @UseGuards(JwtAuthGuard)
  listGithubNotifications(@CurrentUser() user: AuthenticatedUser) {
    return this.mcpService.listGithubNotifications(user.sub);
  }

  @Post('github/issues')
  @UseGuards(JwtAuthGuard)
  createGithubIssue(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CreateGithubIssueDto,
  ) {
    return this.mcpService.createGithubIssue(
      user.sub,
      dto.owner,
      dto.repo,
      dto.title,
      dto.body,
    );
  }

  @Post('execute')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  executeTool(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ExecuteMcpToolDto,
  ) {
    return this.mcpService.executeTool(user.sub, dto.toolName, dto.args ?? {});
  }
}
