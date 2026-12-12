import {
  BadRequestException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { PrismaService } from '../../prisma.service.js';
import { CircleService } from '../circle/circle.service.js';
import { CircleCommerceService } from '../circle/circle-commerce.service.js';
import { UniversityService } from '../university/services/university.service.js';

function getGithubOAuthConfig() {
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

function encodeMcpOAuthState(userId: string, returnTo?: string): string {
  const target = (returnTo || 'academics').trim().toLowerCase();
  return Buffer.from(JSON.stringify({ u: userId, r: target }), 'utf8').toString('base64url');
}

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

@Injectable()
export class McpService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly universityService: UniversityService,
    private readonly circleService: CircleService,
    private readonly circleCommerceService: CircleCommerceService,
  ) {}

  private async getGithubIntegration(userId: string) {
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

  async getConnectorsOverview(userId: string) {
    const [gmailCred, githubCred, syncedEvents] = await Promise.all([
      this.universityService.getUserGmailCredential(userId).catch(() => null),
      this.getGithubIntegration(userId),
      this.universityService.getSyncedGmailEvents(userId).catch(() => []),
    ]);

    const ghCfg = getGithubOAuthConfig();
    let githubMeta: Record<string, unknown> = {};
    if (githubCred?.metadataJson) {
      try {
        githubMeta = JSON.parse(githubCred.metadataJson) as Record<string, unknown>;
      } catch {
        githubMeta = {};
      }
    }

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

  async saveGithubTokenConnection(userId: string, rawToken: string) {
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

  async handleGithubCallback(code: string, rawState?: string) {
    const cfg = getGithubOAuthConfig();
    const { userId, returnTo } = decodeMcpOAuthState(rawState);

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

  async disconnectGithub(userId: string) {
    const repo = (this.prisma as any).universityIntegration;
    if (repo?.deleteMany) {
      await repo.deleteMany({ where: { userId, provider: 'github' } });
    }
    return { disconnected: true };
  }

  async listGithubRepos(userId: string, limit = 15) {
    const cred = await this.getGithubIntegration(userId);
    if (!cred?.accessToken) {
      return {
        connected: false,
        repos: [],
        message: 'Connect GitHub in MCP Plugins first.',
      };
    }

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

  async executeTool(
    userId: string,
    toolName: string,
    args: Record<string, unknown> = {},
  ) {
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
