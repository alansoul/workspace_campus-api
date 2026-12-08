import { IsNotEmpty, IsObject, IsOptional, IsString, MaxLength } from 'class-validator';

export class ConnectGithubTokenDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(300)
  token!: string;
}

export class CreateGithubIssueDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(120)
  owner!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(140)
  repo!: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  title!: string;

  @IsOptional()
  @IsString()
  @MaxLength(4000)
  body?: string;
}

export class ExecuteMcpToolDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  toolName!: string;

  @IsOptional()
  @IsObject()
  args?: Record<string, unknown>;
}
