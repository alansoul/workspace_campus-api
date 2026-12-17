/**
 * @file profile-sanitizer.ts
 * @description Sanitizes and validates freelancer profile data (URLs, slugs, skills, social links,
 * certifications, string lists) and calculates profile completeness scores for Northstar Campus.
 * @architecture Pure utility module under `campus-api/src/modules/freelance/utils`; no database or
 * external service dependencies. Called by freelance profile and portfolio services before persisting input.
 */

// Only allow standard HTTP(S) protocols for external links to prevent javascript:/data: XSS URLs.
const SAFE_URL_PROTOCOLS = new Set(['http:', 'https:']);

// Reject obvious placeholder domains commonly left in sample payloads or templates.
const PLACEHOLDER_URL_FRAGMENTS = [
  'drive.google.com/example-',
  'example.com/',
  'example.org/',
  'placeholder.invalid',
];

/**
 * Allowlisted social and developer platform identifiers supported on freelancer profiles.
 * Unrecognized platform names fall back to `'custom'`.
 */
export const ALLOWED_SOCIAL_PLATFORMS = new Set([
  'github',
  'gitlab',
  'linkedin',
  'website',
  'portfolio',
  'behance',
  'dribbble',
  'figma',
  'codepen',
  'stackoverflow',
  'leetcode',
  'hackerrank',
  'codeforces',
  'kaggle',
  'huggingface',
  'medium',
  'devto',
  'youtube',
  'vimeo',
  'instagram',
  'x',
  'twitter',
  'facebook',
  'scholar',
  'orcid',
  'discord',
  'custom',
]);

/** Normalized skill entry stored on a freelancer profile. */
export interface SanitizedSkillItem {
  name: string;
  category: string;
  proficiency: 'BEGINNER' | 'INTERMEDIATE' | 'ADVANCED' | 'EXPERT';
  yearsUsed: number;
  lastUsedYear?: number;
  featured: boolean;
  evidenceUrl?: string;
}

/** Normalized social or portfolio link entry attached to a freelancer profile. */
export interface SanitizedSocialLink {
  id: string;
  platform: string;
  label: string;
  url: string;
  handle?: string;
  visible: boolean;
  featured: boolean;
  sortOrder: number;
}

/** Normalized certification, award, or credential entry on a freelancer profile. */
export interface SanitizedCertification {
  id: string;
  title: string;
  issuer: string;
  issueDate?: string;
  expiryDate?: string;
  credentialId?: string;
  credentialUrl?: string;
  attachmentUrl?: string;
  skills: string[];
  achievementType: string;
  description?: string;
}

/** Single weighted item in the freelancer profile completeness checklist. */
export interface CompletenessCheckItem {
  key: string;
  label: string;
  done: boolean;
  points: number;
}

/**
 * Validates and trims a user-supplied URL, allowing either internal chat file paths
 * (`/api/chat/files/...`) or real `http:` / `https:` URLs without placeholder fragments.
 * Returns `null` if the value is invalid or unsafe.
 */
export function sanitizeSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  // Why: Allow first-party uploaded chat file references without requiring a full origin.
  if (trimmed.startsWith('/api/chat/files/')) return trimmed.slice(0, 500);
  try {
    const parsed = new URL(trimmed);
    if (!SAFE_URL_PROTOCOLS.has(parsed.protocol)) return null;
    const lower = parsed.toString().toLowerCase();
    if (PLACEHOLDER_URL_FRAGMENTS.some((frag) => lower.includes(frag))) {
      return null;
    }
    return parsed.toString().slice(0, 500);
  } catch {
    return null;
  }
}

/**
 * Converts a candidate public profile handle into a clean lowercase URL slug (`a-z`, `0-9`, `-`, `_`).
 * Returns `null` when the resulting slug is shorter than 3 characters.
 */
export function normalizeProfileSlug(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  // Why: Collapse repeated dashes and strip leading/trailing dashes so URLs stay tidy.
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 72);
  return cleaned.length >= 3 ? cleaned : null;
}

/**
 * Validates and deduplicates an unknown array of detailed skill objects.
 * Clamps experience years, normalizes proficiency levels, sanitizes evidence URLs, and caps at 50 items.
 */
export function sanitizeSkillsDetail(raw: unknown): SanitizedSkillItem[] {
  if (!Array.isArray(raw)) return [];
  const validLevels = new Set(['BEGINNER', 'INTERMEDIATE', 'ADVANCED', 'EXPERT']);
  const seen = new Set<string>();
  const out: SanitizedSkillItem[] = [];

  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const name = typeof obj.name === 'string' ? obj.name.trim().slice(0, 60) : '';
    if (!name) continue;
    // Why: Deduplicate skills case-insensitively while keeping the user's original capitalization.
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);

    const profRaw = String(obj.proficiency || 'INTERMEDIATE').toUpperCase();
    const proficiency = validLevels.has(profRaw)
      ? (profRaw as SanitizedSkillItem['proficiency'])
      : 'INTERMEDIATE';

    // Clamp experience between 0 and 50 years, and validate optional lastUsedYear range.
    const yearsRaw = Number(obj.yearsUsed ?? 1);
    const yearsUsed = Number.isFinite(yearsRaw) ? Math.max(0, Math.min(50, Math.round(yearsRaw))) : 1;

    const lastYearRaw = Number(obj.lastUsedYear);
    const lastUsedYear =
      Number.isFinite(lastYearRaw) && lastYearRaw >= 1990 && lastYearRaw <= 2100
        ? Math.round(lastYearRaw)
        : undefined;

    const evidenceUrl = sanitizeSafeHttpUrl(obj.evidenceUrl) ?? undefined;
    out.push({
      name,
      category:
        typeof obj.category === 'string' && obj.category.trim()
          ? obj.category.trim().slice(0, 60)
          : 'General',
      proficiency,
      yearsUsed,
      ...(lastUsedYear ? { lastUsedYear } : {}),
      featured: Boolean(obj.featured),
      ...(evidenceUrl ? { evidenceUrl } : {}),
    });
    if (out.length >= 50) break;
  }

  return out;
}

/**
 * Validates, deduplicates, and sorts an array of external social/portfolio links.
 * Drops entries with unsafe URLs, clamps field lengths, maps unknown platforms to `'custom'`, and caps at 30 items.
 */
export function sanitizeSocialLinks(raw: unknown): SanitizedSocialLink[] {
  if (!Array.isArray(raw)) return [];
  const out: SanitizedSocialLink[] = [];
  const seenUrls = new Set<string>();

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const safeUrl = sanitizeSafeHttpUrl(obj.url);
    if (!safeUrl) continue;
    // Why: Prevent duplicate links pointing to the same URL regardless of casing.
    const dedupeKey = safeUrl.toLowerCase();
    if (seenUrls.has(dedupeKey)) continue;
    seenUrls.add(dedupeKey);

    const rawPlatform =
      typeof obj.platform === 'string' ? obj.platform.trim().toLowerCase() : 'custom';
    const platform = ALLOWED_SOCIAL_PLATFORMS.has(rawPlatform) ? rawPlatform : 'custom';

    out.push({
      id:
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim().slice(0, 60)
          : `link-${i + 1}`,
      platform,
      label:
        typeof obj.label === 'string' && obj.label.trim()
          ? obj.label.trim().slice(0, 60)
          : platform,
      url: safeUrl,
      ...(typeof obj.handle === 'string' && obj.handle.trim()
        ? { handle: obj.handle.trim().slice(0, 80) }
        : {}),
      visible: obj.visible !== false,
      featured: Boolean(obj.featured),
      sortOrder:
        typeof obj.sortOrder === 'number' && Number.isFinite(obj.sortOrder)
          ? Math.max(0, Math.round(obj.sortOrder))
          : i,
    });
    if (out.length >= 30) break;
  }

  return out.sort((a, b) => a.sortOrder - b.sortOrder);
}

/**
 * Validates and normalizes an array of certifications/achievements, requiring both `title` and `issuer`.
 * Sanitizes credential/attachment URLs and caps at 25 entries.
 */
export function sanitizeCertifications(raw: unknown): SanitizedCertification[] {
  if (!Array.isArray(raw)) return [];
  const out: SanitizedCertification[] = [];

  for (let i = 0; i < raw.length; i++) {
    const entry = raw[i];
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const title = typeof obj.title === 'string' ? obj.title.trim().slice(0, 140) : '';
    const issuer = typeof obj.issuer === 'string' ? obj.issuer.trim().slice(0, 120) : '';
    if (!title || !issuer) continue;

    const credentialUrl = sanitizeSafeHttpUrl(obj.credentialUrl) ?? undefined;
    const attachmentUrl = sanitizeSafeHttpUrl(obj.attachmentUrl) ?? undefined;
    const skills = Array.isArray(obj.skills)
      ? obj.skills
          .map((s) => (typeof s === 'string' ? s.trim().slice(0, 50) : ''))
          .filter(Boolean)
          .slice(0, 12)
      : [];

    out.push({
      id:
        typeof obj.id === 'string' && obj.id.trim()
          ? obj.id.trim().slice(0, 60)
          : `cert-${i + 1}`,
      title,
      issuer,
      ...(typeof obj.issueDate === 'string' && obj.issueDate.trim()
        ? { issueDate: obj.issueDate.trim().slice(0, 32) }
        : {}),
      ...(typeof obj.expiryDate === 'string' && obj.expiryDate.trim()
        ? { expiryDate: obj.expiryDate.trim().slice(0, 32) }
        : {}),
      ...(typeof obj.credentialId === 'string' && obj.credentialId.trim()
        ? { credentialId: obj.credentialId.trim().slice(0, 80) }
        : {}),
      ...(credentialUrl ? { credentialUrl } : {}),
      ...(attachmentUrl ? { attachmentUrl } : {}),
      skills,
      achievementType:
        typeof obj.achievementType === 'string' && obj.achievementType.trim()
          ? obj.achievementType.trim().slice(0, 60)
          : 'CERTIFICATION',
      ...(typeof obj.description === 'string' && obj.description.trim()
        ? { description: obj.description.trim().slice(0, 800) }
        : {}),
    });
    if (out.length >= 25) break;
  }

  return out;
}

/**
 * Cleans an array of strings by trimming whitespace, ignoring non-strings/blanks,
 * deduplicating case-insensitively, and capping item count and string length.
 */
export function sanitizeStringList(raw: unknown, maxItems = 30, maxLen = 60): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const cleaned = item.trim().slice(0, maxLen);
    if (!cleaned) continue;
    const key = cleaned.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(cleaned);
    if (out.length >= maxItems) break;
  }
  return out;
}

/**
 * Computes a 0-100 freelancer profile completeness score alongside a weighted checklist
 * so the UI can show exactly which sections remain unfinished.
 */
export function computeFreelancerCompleteness(params: {
  avatarUrl?: string | null;
  bannerUrl?: string | null;
  bannerPreset?: string | null;
  headline?: string | null;
  shortIntro?: string | null;
  bio?: string | null;
  skillsCount: number;
  portfolioCount: number;
  experienceCount: number;
  educationCount: number;
  certificationsCount: number;
  socialLinksCount: number;
  hourlyRateMinor?: number | null;
  servicesCount?: number;
  isPublished?: boolean;
}): { score: number; checklist: CompletenessCheckItem[] } {
  // Why: Each milestone sums to 100 points total so partial profiles get deterministic guidance.
  const checklist: CompletenessCheckItem[] = [
    {
      key: 'photo',
      label: 'Profile photo or brand avatar',
      done: Boolean(params.avatarUrl?.trim()),
      points: 10,
    },
    {
      key: 'banner',
      label: 'Cover banner or studio header',
      done: Boolean(params.bannerUrl?.trim() || params.bannerPreset?.trim()),
      points: 10,
    },
    {
      key: 'overview',
      label: 'Headline, intro, and detailed bio',
      done:
        Boolean(params.headline && params.headline.trim().length >= 6) &&
        Boolean(params.bio && params.bio.trim().length >= 40),
      points: 15,
    },
    {
      key: 'skills',
      label: 'At least 3 structured skills',
      done: params.skillsCount >= 3,
      points: 15,
    },
    {
      key: 'portfolio',
      label: 'Portfolio project showcase',
      done: params.portfolioCount >= 1,
      points: 15,
    },
    {
      key: 'background',
      label: 'Work experience or academic profile',
      done: params.experienceCount >= 1 || params.educationCount >= 1,
      points: 10,
    },
    {
      key: 'credentials',
      label: 'Certifications or achievements',
      done: params.certificationsCount >= 1,
      points: 5,
    },
    {
      key: 'socialLinks',
      label: 'Social or developer links',
      done: params.socialLinksCount >= 1,
      points: 10,
    },
    {
      key: 'rates',
      label: 'Hourly rate and service offering',
      done: (params.hourlyRateMinor ?? 0) > 0 || (params.servicesCount ?? 0) > 0,
      points: 5,
    },
    {
      key: 'published',
      label: 'Public portfolio published',
      done: Boolean(params.isPublished),
      points: 5,
    },
  ];

  const score = Math.min(
    100,
    checklist.reduce((sum, item) => sum + (item.done ? item.points : 0), 0),
  );
  return { score, checklist };
}
