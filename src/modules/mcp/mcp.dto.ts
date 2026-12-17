/**
 * @file mcp.dto.ts
 * @description Defines Data Transfer Objects (DTOs) and validation rules for MCP connector and tool-execution requests.
 * @architecture Used by McpController route handlers so NestJS's ValidationPipe validates incoming JSON bodies before McpService runs.
 */
import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

/**
 * Request body for manually connecting GitHub using a Personal Access Token.
 */
export class ConnectGithubTokenDto {
  /** Raw GitHub Personal Access Token supplied by the user (max 300 characters). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  token!: string;
}

/**
 * Request body for creating a GitHub issue in a target repository via MCP.
 */
export class CreateGithubIssueDto {
  /** GitHub username or organization that owns the repository. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  owner!: string;

  /** Target repository name (without the owner prefix). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(140)
  repo!: string;

  /** Short title for the new GitHub issue. */
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  /** Optional Markdown description body for the GitHub issue. */
  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string;
}

/**
 * Request body for invoking an MCP connector tool by name with arbitrary arguments.
 */
export class ExecuteMcpToolDto {
  /** Namespaced MCP tool identifier (for example, `github.list_repos` or `circle.search_messages`). */
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  toolName!: string;

  /** Optional key-value argument object forwarded to the selected MCP tool handler. */
  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;
}
