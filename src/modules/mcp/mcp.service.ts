/**
 * @file mcp.service.ts
 * @description Implements MCP connector discovery, GitHub OAuth and Personal Access Token connections, GitHub REST API wrappers, and unified MCP tool execution in Northstar Campus.
 * @architecture Called by McpController. Reads/writes GitHub tokens via PrismaService (`universityIntegration` and `user`), calls `api.github.com` / `github.com` over HTTP, and delegates Gmail and Circle tools to UniversityService, CircleService, and CircleCommerceService.
 */
import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { CircleService } from '../circle/circle.service.js';
import { CircleCommerceService } from '../circle/circle-commerce.service.js';
import { UniversityService } from '../university/services/university.service.js';

/**
 * Reads GitHub OAuth credentials and callback URL settings from environment variables.
 * Supports both `GITHUB_CLIENT_*` and `GITHUB_OAUTH_CLIENT_*` naming variants and derives a default callback URL when none is configured.
 */
function getGithubOAuthConfig() {
  // Strip accidental surrounding double quotes and whitespace from .env values.
  const clean = (val?: string) => (val ? val.replace(/^"|"$/g, '').trim() : '');
  const clientId = clean(process.env.GITHUB_CLIENT_ID) || clean(process.env.GITHUB_OAUTH_CLIENT_ID);
  const clientSecret =
    clean(process.env.GITHUB_CLIENT_SECRET) || clean(process.env.GITHUB_OAUTH_CLIENT_SECRET);
  const defaultBackend =
    clean(process.env.BACKEND_URL) ||
    (process.env.NODE_ENV === 'production'
      ? 'https://workspace-campus-api-s0d3.onrender.com'
      : 'http://localhost:4000');
  const redirectUri =
    clean(process.env.GITHUB_REDIRECT_URI) ||
    clean(process.env.GITHUB_CALLBACK_URL) ||
    `${defaultBackend.replace(/\/+$/, '')}/api/mcp/github/callback`;
  return {
    configured: Boolean(clientId && clientSecret),
    clientId,
    clientSecret,
    redirectUri,
  };
}

/**
 * Encodes the user ID and post-login return destination into a URL-safe base64url OAuth `state` token.
 */
function encodeMcpOAuthState(userId: string, returnTo?: string): string {
  const target = (returnTo || 'academics').trim().toLowerCase();
  return Buffer.from(JSON.stringify({ u: userId, r: target }), 'utf8').toString('base64url');
}

/**
 * Decodes the GitHub OAuth `state` parameter back into `{ userId, returnTo }`.
 * Falls back to treating a plain non-JSON `state` string as the `userId` for backwards compatibility.
 */
function decodeMcpOAuthState(rawState?: string): { userId: string; returnTo: string } {
  const state = (rawState || '').trim();
  if (!state) return { userId: '', returnTo: 'academics' };
  try {
    const decoded = Buffer.from(state, 'base64url').toString('utf8');
    if (decoded.startsWith('{')) {
      const parsed = JSON.parse(decoded) as { u?: string; r?: string };
      return { userId: parsed.u || '', returnTo: parsed.r || 'academics' };
    }
  } catch {
    // Ignore decode failure
  }
  return { userId: state, returnTo: 'academics' };
}

/**
 * Service managing MCP connector integrations (GitHub, Gmail, Circle) and tool dispatch.
 */
@Injectable()
export class McpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly universityService: UniversityService,
    private readonly circleService: CircleService,
    private readonly circleCommerceService: CircleCommerceService,
  ) {}

  /**
   * Fetches the user's stored GitHub integration row from Prisma, returning `null` if unavailable or missing.
   */
  private async getGithubIntegration(userId: string) {
    // Why: Access `universityIntegration` dynamically so missing/unmigrated client types fail gracefully with null.
    const repo = (this.prisma as any).universityIntegration;
    if (!repo?.findUnique || !userId) return null;
    try {
      return await repo.findUnique({
        where: { userId_provider: { userId, provider: 'github' } },
      });
    } catch {
      return null;
    }
  }

  /**
   * Performs an authenticated GitHub REST API request with standard headers and a 10-second timeout.
   * Translates HTTP 401 into `UnauthorizedException` and other non-2xx statuses into `BadRequestException`.
   */
  private async fetchGithubJson<T>(path: string, accessToken: string, init?: RequestInit): Promise<T> {
    const headers = new Headers(init?.headers);
    headers.set('Accept', 'application/vnd.github+json');
    headers.set('Authorization', `Bearer ${accessToken}`);
    headers.set('User-Agent', 'Northstar-Campus-MCP/1.0');
    headers.set('X-GitHub-Api-Version', '2022-11-28');
    const res = await fetch(`https://api.github.com${path}`, {
      ...init,
      headers,
      signal: AbortSignal.timeout(10000),
    });

    if (res.status === 401) {
      throw new UnauthorizedException('GitHub token expired or revoked. Please reconnect GitHub.');
    }
    if (!res.ok) {
      const msg = await res.text().catch(() => '');
      throw new BadRequestException(`GitHub API error (${res.status}): ${msg.slice(0, 180)}`);
    }
    return (await res.json()) as T;
  }

  /**
   * Aggregates connection status, account labels, and supported tool names across Gmail, GitHub, and Circle MCP connectors.
   */
  async getConnectorsOverview(userId: string) {
    // Step 1: Load Gmail credentials, GitHub integration, and synced Gmail events concurrently.
    const [gmailCred, githubCred, syncedEvents] = await Promise.all([
      this.universityService.getUserGmailCredential(userId).catch(() => null),
      this.getGithubIntegration(userId),
      this.universityService.getSyncedGmailEvents(userId).catch(() => []),
    ]);

    const ghCfg = getGithubOAuthConfig();
    // Step 2: Parse cached GitHub profile metadata JSON defensively so corrupt metadata does not break the overview.
    let githubMeta: Record<string, unknown> = {};
    if (githubCred?.metadataJson) {
      try {
        githubMeta = JSON.parse(githubCred.metadataJson) as Record<string, unknown>;
      } catch {
        githubMeta = {};
      }
    }

    // Step 3: Return normalized connector cards consumed by the UI and agent connector picker.
    return {
      connectors: [
        {
          id: 'gmail',
          name: 'Gmail & Event Sync MCP',
          connected: Boolean(gmailCred?.accessToken || gmailCred?.refreshToken),
          accountLabel: gmailCred?.email || null,
          syncedEventsCount: Array.isArray(syncedEvents) ? syncedEvents.length : 0,
          tools: ['gmail.sync_inbox', 'gmail.list_events'],
        },
        {
          id: 'github',
          name: 'GitHub MCP',
          connected: Boolean(githubCred?.accessToken),
          oauthConfigured: ghCfg.configured,
          supportsTokenAuth: true,
          accountLabel:
            githubCred?.accountHandle ||
            (githubMeta.login ? `@${String(githubMeta.login)}` : githubCred?.email) ||
            null,
          profileUrl: githubMeta.htmlUrl || null,
          tools: ['github.list_repos', 'github.list_notifications', 'github.create_issue'],
        },
        {
          id: 'circle',
          name: 'Northstar Circle MCP',
          connected: true,
          accountLabel: 'Built-in Workspace Server',
          tools: ['circle.list_events', 'circle.search_messages'],
        },
      ],
    };
  }

  /**
   * Builds the GitHub OAuth authorization URL with encoded `state`, or indicates that only Personal Access Token auth is available.
   */
  getGithubConnectUrl(userId: string, returnTo?: string) {
    const cfg = getGithubOAuthConfig();
    if (!cfg.configured) {
      return {
        configured: false,
        supportsTokenFallback: true,
        url: null,
        message: 'GitHub OAuth app credentials are not set on the server. Connect directly using a GitHub Personal Access Token.',
      };
    }

    const state = encodeURIComponent(encodeMcpOAuthState(userId, returnTo));
    const scope = encodeURIComponent('read:user user:email repo notifications');
    const url = `https://github.com/login/oauth/authorize?client_id=${encodeURIComponent(
      cfg.clientId,
    )}&redirect_uri=${encodeURIComponent(cfg.redirectUri)}&scope=${scope}&state=${state}`;

    return {
      configured: true,
      supportsTokenFallback: true,
      url,
    };
  }

  /**
   * Validates a GitHub OAuth or Personal Access Token against `/user`, stores it in Prisma, and updates the user's profile GitHub link.
   */
  async saveGithubTokenConnection(userId: string, rawToken: string) {
    // Step 1: Reject blank tokens and verify the token by fetching the GitHub user's profile.
    const token = rawToken.trim();
    if (!token) {
      throw new BadRequestException('A valid GitHub access token is required.');
    }

    const profile = await this.fetchGithubJson<{
      id: number;
      login: string;
      name?: string;
      email?: string | null;
      avatar_url?: string;
      html_url?: string;
      public_repos?: number;
    }>('/user', token);

    const repo = (this.prisma as any).universityIntegration;
    if (!repo?.upsert) {
      throw new BadRequestException('Integration storage is unavailable.');
    }

    const meta = {
      id: profile.id,
      login: profile.login,
      name: profile.name || profile.login,
      avatarUrl: profile.avatar_url || null,
      htmlUrl: profile.html_url || `https://github.com/${profile.login}`,
      publicRepos: profile.public_repos ?? 0,
    };

    // Step 2: Upsert the encrypted/stored token and profile snapshot keyed by (userId, 'github').
    await repo.upsert({
      where: { userId_provider: { userId, provider: 'github' } },
      create: {
        userId,
        provider: 'github',
        email: profile.email || null,
        accountHandle: profile.login,
        accessToken: token,
        metadataJson: JSON.stringify(meta),
      },
      update: {
        email: profile.email || null,
        accountHandle: profile.login,
        accessToken: token,
        metadataJson: JSON.stringify(meta),
      },
    });

    // Step 3: Best-effort sync of the user's public GitHub profile URL; ignore failure if the user row cannot be updated.
    const userRepo = (this.prisma as any).user;
    if (userRepo?.update && profile.html_url) {
      await userRepo
        .update({
          where: { id: userId },
          data: { githubUrl: profile.html_url },
        })
        .catch(() => null);
    }

    return {
      connected: true,
      provider: 'github',
      account: meta,
    };
  }

  /**
   * Completes the GitHub OAuth callback by exchanging the temporary authorization `code` for an access token and saving it.
   */
  async handleGithubCallback(code: string, rawState?: string) {
    const cfg = getGithubOAuthConfig();
    // Step 1: Decode `state` to identify which Northstar user started OAuth and where to redirect afterward.
    const { userId, returnTo } = decodeMcpOAuthState(rawState);

    // Step 2: Exchange the OAuth authorization code for a GitHub access token when all required params and server credentials exist.
    if (code && userId && cfg.configured) {
      const tokenRes = await fetch('https://github.com/login/oauth/access_token', {
        method: 'POST',
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          client_id: cfg.clientId,
          client_secret: cfg.clientSecret,
          code,
          redirect_uri: cfg.redirectUri,
        }),
        signal: AbortSignal.timeout(10000),
      });
      const tokenData = (await tokenRes.json()) as { access_token?: string };
      if (tokenData.access_token) {
        await this.saveGithubTokenConnection(userId, tokenData.access_token);
      }
    }

    return { returnTo };
  }

  /**
   * Removes the user's saved GitHub integration credentials from the database.
   */
  async disconnectGithub(userId: string) {
    const repo = (this.prisma as any).universityIntegration;
    if (repo?.deleteMany) {
      await repo.deleteMany({ where: { userId, provider: 'github' } });
    }
    return { disconnected: true };
  }

  /**
   * Lists the user's GitHub repositories sorted by most recently updated, clamping `limit` between 1 and 40.
   */
  async listGithubRepos(userId: string, limit = 15) {
    const cred = await this.getGithubIntegration(userId);
    if (!cred?.accessToken) {
      return {
        connected: false,
        repos: [],
        message: 'Connect GitHub in MCP Plugins first.',
      };
    }

    // Clamp `limit` to [1, 40] to avoid invalid or overly large GitHub API page requests.
    const safeLimit = Math.min(Math.max(limit, 1), 40);
    const repos = await this.fetchGithubJson<
      Array<{
        id: number;
        name: string;
        full_name: string;
        private: boolean;
        html_url: string;
        description?: string | null;
        language?: string | null;
        stargazers_count?: number;
        open_issues_count?: number;
        updated_at?: string;
        default_branch?: string;
      }>
    >(`/user/repos?sort=updated&per_page=${safeLimit}`, cred.accessToken);

    return {
      connected: true,
      accountHandle: cred.accountHandle || null,
      repos: (repos || []).map((r) => ({
        id: r.id,
        name: r.name,
        fullName: r.full_name,
        isPrivate: Boolean(r.private),
        url: r.html_url,
        description: r.description || '',
        language: r.language || null,
        stars: r.stargazers_count ?? 0,
        openIssues: r.open_issues_count ?? 0,
        updatedAt: r.updated_at || null,
        defaultBranch: r.default_branch || 'main',
      })),
    };
  }

  /**
   * Fetches up to 20 unread/active GitHub notifications for the connected user.
   */
  async listGithubNotifications(userId: string) {
    const cred = await this.getGithubIntegration(userId);
    if (!cred?.accessToken) {
      return { connected: false, notifications: [] };
    }

    const items = await this.fetchGithubJson<
      Array<{
        id: string;
        unread: boolean;
        reason: string;
        updated_at: string;
        subject?: { title?: string; type?: string; url?: string };
        repository?: { full_name?: string; html_url?: string };
      }>
    >('/notifications?all=false&per_page=20', cred.accessToken);

    return {
      connected: true,
      notifications: (items || []).map((n) => ({
        id: n.id,
        unread: Boolean(n.unread),
        reason: n.reason,
        title: n.subject?.title || 'Notification',
        type: n.subject?.type || 'Activity',
        repoFullName: n.repository?.full_name || '',
        repoUrl: n.repository?.html_url || null,
        updatedAt: n.updated_at,
      })),
    };
  }

  /**
   * Creates a new GitHub issue in `owner/repoName` using the user's connected GitHub token.
   */
  async createGithubIssue(
    userId: string,
    owner: string,
    repoName: string,
    title: string,
    body?: string,
  ) {
    const cred = await this.getGithubIntegration(userId);
    if (!cred?.accessToken) {
      throw new BadRequestException('Connect your GitHub account before creating issues.');
    }

    // URL-encode owner and repo segments to safely build the GitHub REST path.
    const cleanOwner = encodeURIComponent(owner.trim());
    const cleanRepo = encodeURIComponent(repoName.trim());
    const created = await this.fetchGithubJson<{
      id: number;
      number: number;
      title: string;
      html_url: string;
      state: string;
    }>(`/repos/${cleanOwner}/${cleanRepo}/issues`, cred.accessToken, {
      method: 'POST',
      body: JSON.stringify({
        title: title.trim(),
        body: body?.trim() || undefined,
      }),
    });

    return {
      created: true,
      issue: {
        id: created.id,
        number: created.number,
        title: created.title,
        url: created.html_url,
        state: created.state,
      },
    };
  }

  /**
   * Routes a named MCP tool invocation (`github.*`, `gmail.*`, `circle.*`) to its corresponding service handler.
   */
  async executeTool(
    userId: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ) {
    // Dispatch based on trimmed tool name; reject unknown tools explicitly.
    switch (toolName.trim()) {
      case 'github.list_repos': {
        const limit = typeof args.limit === 'number' ? args.limit : 15;
        return this.listGithubRepos(userId, limit);
      }
      case 'github.list_notifications':
        return this.listGithubNotifications(userId);
      case 'github.create_issue': {
        const owner = String(args.owner || '').trim();
        const repo = String(args.repo || '').trim();
        const title = String(args.title || '').trim();
        const body = typeof args.body === 'string' ? args.body : undefined;
        if (!owner || !repo || !title) {
          throw new BadRequestException('owner, repo, and title are required for github.create_issue.');
        }
        return this.createGithubIssue(userId, owner, repo, title, body);
      }
      case 'gmail.list_events': {
        const events = await this.universityService.getSyncedGmailEvents(userId);
        return { events, total: events.length };
      }
      case 'circle.list_events':
        return this.circleCommerceService.listCircleEvents(userId);
      case 'circle.search_messages': {
        const q = typeof args.q === 'string' ? args.q : '';
        const channelId = typeof args.channelId === 'string' ? args.channelId : undefined;
        return this.circleService.searchMessages(userId, q, channelId, 20);
      }
      default:
        throw new BadRequestException(`Unsupported MCP tool: ${toolName}`);
    }
  }
}
