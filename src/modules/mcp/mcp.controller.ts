/**
 * @file mcp.controller.ts
 * @description Exposes HTTP endpoints for managing MCP connectors (GitHub, Gmail, Circle), completing GitHub OAuth, and executing MCP tools.
 * @architecture Mounted at route prefix `/mcp` inside McpModule; protects user-scoped endpoints with JwtAuthGuard and delegates business logic to McpService.
 */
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

/**
 * HTTP controller for MCP connector status, GitHub OAuth/token flows, GitHub actions, and unified tool execution.
 */
@Controller('mcp')
export class McpController {
  constructor(private readonly mcpService: McpService) {}

  /**
   * Returns connection status and available tool lists for all MCP connectors (Gmail, GitHub, Circle).
   */
  @Get('connectors')
  @UseGuards(JwtAuthGuard)
  getConnectors(@CurrentUser() user: AuthenticatedUser) {
    return this.mcpService.getConnectorsOverview(user.sub);
  }

  /**
   * Builds a GitHub OAuth authorization URL (or reports token-fallback support if OAuth env vars are unset).
   */
  @Get('github/connect-url')
  @UseGuards(JwtAuthGuard)
  getGithubConnectUrl(
    @CurrentUser() user: AuthenticatedUser,
    @Query('returnTo') returnTo?: string,
  ) {
    return this.mcpService.getGithubConnectUrl(user.sub, returnTo);
  }

  /**
   * Handles the browser redirect back from GitHub OAuth, exchanges the code for a token, and sends the user back to the originating app surface.
   * Note: Intentionally unauthenticated because GitHub redirects the user's browser directly without a Northstar Bearer JWT; `state` identifies the user.
   */
  @Get('github/callback')
  async handleGithubCallback(
    @Query('code') code: string,
    @Query('state') state: string,
    @Res() res: Response,
  ) {
    // Step 1: Exchange the OAuth `code` for a GitHub token (if configured) and decode `returnTo` from `state`.
    const { returnTo } = await this.mcpService.handleGithubCallback(code, state);

    // Step 2: Native mobile/desktop clients open OAuth in an external browser, so serve an HTML page with a custom deep-link back to the app.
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

    // Step 3: Normalize FRONTEND_URL so the redirect always has a valid http(s) scheme and no trailing slash.
    let frontendUrl = process.env.FRONTEND_URL || 'https://workspace-campus-web.vercel.app';
    if (!frontendUrl.startsWith('http://') && !frontendUrl.startsWith('https://')) {
      frontendUrl = `https://${frontendUrl}`;
    }
    frontendUrl = frontendUrl.replace(/\/+$/, '');
    // Step 4: Redirect web users back to either the AI chat view or the academics page.
    if (returnTo === 'chat') {
      return res.redirect(`${frontendUrl}/chat?github_connected=true`);
    }
    return res.redirect(`${frontendUrl}/academics?github_connected=true`);
  }

  /**
   * Connects the signed-in user's GitHub account using a manually provided Personal Access Token.
   */
  @Post('github/token')
  @UseGuards(JwtAuthGuard)
  @HttpCode(HttpStatus.OK)
  connectGithubToken(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: ConnectGithubTokenDto,
  ) {
    return this.mcpService.saveGithubTokenConnection(user.sub, dto.token);
  }

  /**
   * Disconnects the signed-in user's stored GitHub integration.
   */
  @Delete('github')
  @UseGuards(JwtAuthGuard)
  disconnectGithub(@CurrentUser() user: AuthenticatedUser) {
    return this.mcpService.disconnectGithub(user.sub);
  }

  /**
   * Lists recently updated GitHub repositories for the signed-in user.
   */
  @Get('github/repos')
  @UseGuards(JwtAuthGuard)
  listGithubRepos(
    @CurrentUser() user: AuthenticatedUser,
    @Query('limit') limit?: string,
  ) {
    // Parse optional query string limit safely; fall back to 15 when missing or non-numeric (e.g. NaN).
    const parsedLimit = limit ? Number.parseInt(limit, 10) : 15;
    return this.mcpService.listGithubRepos(
      user.sub,
      Number.isFinite(parsedLimit) ? parsedLimit : 15,
    );
  }

  /**
   * Lists unread/active GitHub notifications for the signed-in user.
   */
  @Get('github/notifications')
  @UseGuards(JwtAuthGuard)
  listGithubNotifications(@CurrentUser() user: AuthenticatedUser) {
    return this.mcpService.listGithubNotifications(user.sub);
  }

  /**
   * Creates a new issue in a GitHub repository on behalf of the signed-in user.
   */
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

  /**
   * Executes a named MCP tool (e.g. `github.list_repos`, `gmail.list_events`, `circle.search_messages`) for the signed-in user.
   */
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
