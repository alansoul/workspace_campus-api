/**
 * @file circle-permissions.ts
 * @description Defines channel types, community visibility tiers, Circle permission flags, default role presets, and the deterministic channel permission resolver.
 * @architecture Shared domain utility imported by `CircleCommunitiesService` and Circle chat permission checks; pure functions with no database or network dependencies.
 */

/** Supported channel formats inside a Northstar Circle community. */
export const CIRCLE_CHANNEL_TYPES = [
  'TEXT',
  'ANNOUNCEMENT',
  'FORUM',
  'MEDIA',
  'VOICE',
  'STAGE',
  'EVENT',
  'RESOURCE',
] as const;

/** Union of valid Circle channel type strings. */
export type CircleChannelType = (typeof CIRCLE_CHANNEL_TYPES)[number];

/** Who can discover and join a Circle community without an invite code. */
export const COMMUNITY_VISIBILITIES = [
  'PUBLIC',
  'CAMPUS_ONLY',
  'PRIVATE',
] as const;

/** Union of valid community visibility levels. */
export type CommunityVisibility = (typeof COMMUNITY_VISIBILITIES)[number];

/** Granular capability flags assigned to community roles and channel overrides. */
export const CIRCLE_PERMISSIONS = [
  'VIEW_CHANNEL',
  'SEND_MESSAGES',
  'CREATE_THREADS',
  'SEND_IN_THREADS',
  'MANAGE_MESSAGES',
  'MANAGE_CHANNELS',
  'MANAGE_ROLES',
  'KICK_MEMBERS',
  'BAN_MEMBERS',
  'MUTE_MEMBERS',
  'MANAGE_INVITES',
  'MODERATE_THREADS',
  'START_CALLS',
  'SPEAK_IN_STAGE',
  'ADMINISTRATOR',
] as const;

/** Union of all recognized Circle permission identifiers. */
export type CirclePermission = (typeof CIRCLE_PERMISSIONS)[number];

// Fast lookup set used to discard unknown permission strings during normalization.
const PERMISSION_SET = new Set<string>(CIRCLE_PERMISSIONS);

/** Baseline permissions seeded onto the default `@everyone` role for new communities. */
export const DEFAULT_EVERYONE_PERMISSIONS: CirclePermission[] = [
  'VIEW_CHANNEL',
  'SEND_MESSAGES',
  'CREATE_THREADS',
  'SEND_IN_THREADS',
  'START_CALLS',
];

/** Default permissions seeded onto the `Moderator` role for new communities. */
export const DEFAULT_MODERATOR_PERMISSIONS: CirclePermission[] = [
  ...DEFAULT_EVERYONE_PERMISSIONS,
  'MANAGE_MESSAGES',
  'MUTE_MEMBERS',
  'KICK_MEMBERS',
  'MODERATE_THREADS',
  'MANAGE_INVITES',
  'SPEAK_IN_STAGE',
];

/** Default permissions seeded onto the `Admin` role for new communities (grants all capabilities). */
export const DEFAULT_ADMIN_PERMISSIONS: CirclePermission[] = [
  ...CIRCLE_PERMISSIONS,
];

/**
 * Sanitizes an untrusted array of permission strings into unique, valid `CirclePermission` values.
 */
export function normalizePermissionList(input: unknown): CirclePermission[] {
  if (!Array.isArray(input)) return [];
  const unique = new Set<CirclePermission>();
  for (const item of input) {
    if (typeof item === 'string') {
      const upper = item.trim().toUpperCase();
      if (PERMISSION_SET.has(upper)) {
        unique.add(upper as CirclePermission);
      }
    }
  }
  return Array.from(unique);
}

/**
 * Safely parses a JSON-encoded permission list from the database, falling back to `[]` if blank or malformed.
 */
export function parsePermissionJson(raw?: string | null): CirclePermission[] {
  if (!raw || !raw.trim()) return [];
  try {
    return normalizePermissionList(JSON.parse(raw));
  } catch {
    return [];
  }
}

/** Role record shape accepted by the permission resolver (either pre-parsed or JSON-encoded). */
export interface RolePermissionInput {
  id: string;
  name: string;
  isDefault?: boolean;
  position?: number;
  permissionsJson?: string | null;
  permissions?: CirclePermission[];
}

/** Per-channel allow/deny permission override tied to a single community role. */
export interface ChannelOverrideInput {
  roleId: string;
  allowJson?: string | null;
  denyJson?: string | null;
  allow?: CirclePermission[];
  deny?: CirclePermission[];
}

/** Final computed permission flags and convenient boolean capability checks for a user in a channel. */
export interface EffectivePermissionResolution {
  isOwner: boolean;
  isAdmin: boolean;
  isBanned: boolean;
  basePermissions: CirclePermission[];
  permissions: CirclePermission[];
  appliedOverrideRoleIds: string[];
  canView: boolean;
  canSend: boolean;
  canCreateThread: boolean;
  canSendInThread: boolean;
  canManageMessages: boolean;
  canManageChannels: boolean;
  canManageRoles: boolean;
  canModerateMembers: boolean;
  canModerateThreads: boolean;
}

/**
 * Deterministic Role Hierarchy & Channel Override Conflict Resolution Engine.
 * Precedence:
 * 1. Community ban -> zero permissions.
 * 2. Community Owner or ADMINISTRATOR role -> full permissions (subject only to ban check).
 * 3. Union `@everyone` default role + all assigned user roles = base permissions.
 * 4. Apply `@everyone` channel override (deny first, then allow).
 * 5. Apply union across assigned member roles' channel overrides (deny union first, then allow union so role-level allow resolves conflicts in favor of explicit grant).
 * 6. Apply channel-level state rules (ANNOUNCEMENT / isLocked / muted).
 */
export function resolveChannelPermissions(params: {
  userId: string;
  communityOwnerId: string;
  isBanned?: boolean;
  isMuted?: boolean;
  allRoles: RolePermissionInput[];
  assignedRoleIds: string[];
  overrides: ChannelOverrideInput[];
  channelType?: string | null;
  isChannelLocked?: boolean;
}): EffectivePermissionResolution {
  // Step 1: Banned members get zero permissions regardless of any roles or overrides.
  if (params.isBanned) {
    return {
      isOwner: false,
      isAdmin: false,
      isBanned: true,
      basePermissions: [],
      permissions: [],
      appliedOverrideRoleIds: [],
      canView: false,
      canSend: false,
      canCreateThread: false,
      canSendInThread: false,
      canManageMessages: false,
      canManageChannels: false,
      canManageRoles: false,
      canModerateMembers: false,
      canModerateThreads: false,
    };
  }

  // Step 3: Collect @everyone default roles and the member's explicitly assigned roles into base permissions.
  const assignedSet = new Set(params.assignedRoleIds);
  const defaultRoleIds = new Set(
    params.allRoles.filter((r) => r.isDefault).map((r) => r.id),
  );

  const memberRoles = params.allRoles.filter(
    (r) => r.isDefault || assignedSet.has(r.id),
  );

  const baseSet = new Set<CirclePermission>();
  for (const role of memberRoles) {
    const perms = role.permissions ?? parsePermissionJson(role.permissionsJson);
    for (const p of perms) baseSet.add(p);
  }

  // Step 2: Community owners and ADMINISTRATOR role holders receive full access (muted users still cannot send).
  const isOwner = params.userId === params.communityOwnerId;
  const isAdmin = isOwner || baseSet.has('ADMINISTRATOR');

  if (isAdmin) {
    return {
      isOwner,
      isAdmin: true,
      isBanned: false,
      basePermissions: Array.from(baseSet),
      permissions: [...CIRCLE_PERMISSIONS],
      appliedOverrideRoleIds: [],
      canView: true,
      canSend: !params.isMuted,
      canCreateThread: !params.isMuted,
      canSendInThread: !params.isMuted,
      canManageMessages: true,
      canManageChannels: true,
      canManageRoles: true,
      canModerateMembers: true,
      canModerateThreads: true,
    };
  }

  const resolved = new Set<CirclePermission>(baseSet);
  const appliedOverrideRoleIds: string[] = [];

  // Step 4: @everyone channel override
  for (const ov of params.overrides) {
    if (!defaultRoleIds.has(ov.roleId)) continue;
    appliedOverrideRoleIds.push(ov.roleId);
    const deny = ov.deny ?? parsePermissionJson(ov.denyJson);
    const allow = ov.allow ?? parsePermissionJson(ov.allowJson);
    // Why: Apply denies before allows so an explicit channel allow wins over a default deny.
    for (const p of deny) resolved.delete(p);
    for (const p of allow) resolved.add(p);
  }

  // Step 5: Aggregate assigned member roles' channel overrides (allow resolves deny conflicts)
  const roleDeny = new Set<CirclePermission>();
  const roleAllow = new Set<CirclePermission>();
  for (const ov of params.overrides) {
    if (!assignedSet.has(ov.roleId) || defaultRoleIds.has(ov.roleId)) continue;
    appliedOverrideRoleIds.push(ov.roleId);
    const deny = ov.deny ?? parsePermissionJson(ov.denyJson);
    const allow = ov.allow ?? parsePermissionJson(ov.allowJson);
    for (const p of deny) roleDeny.add(p);
    for (const p of allow) roleAllow.add(p);
  }
  // Why: Union all assigned role denies/allows first so an allow on one role overrides a deny on another.
  for (const p of roleDeny) resolved.delete(p);
  for (const p of roleAllow) resolved.add(p);

  // Step 6: Channel type / lock / mute enforcement
  // Why: Users who cannot view a channel should not retain any interactive permissions inside it.
  if (!resolved.has('VIEW_CHANNEL')) {
    resolved.clear();
  }

  // Why: Announcement channels restrict posting to moderators or channel managers.
  if (
    params.channelType?.toUpperCase() === 'ANNOUNCEMENT' &&
    !resolved.has('MANAGE_MESSAGES') &&
    !resolved.has('MANAGE_CHANNELS')
  ) {
    resolved.delete('SEND_MESSAGES');
  }

  // Why: Locked channels prevent regular members from posting or starting/replying in threads.
  if (
    params.isChannelLocked &&
    !resolved.has('MANAGE_MESSAGES') &&
    !resolved.has('MODERATE_THREADS')
  ) {
    resolved.delete('SEND_MESSAGES');
    resolved.delete('CREATE_THREADS');
    resolved.delete('SEND_IN_THREADS');
  }

  // Why: Active community mutes silence messaging and stage speaking while preserving read access.
  if (params.isMuted) {
    resolved.delete('SEND_MESSAGES');
    resolved.delete('CREATE_THREADS');
    resolved.delete('SEND_IN_THREADS');
    resolved.delete('SPEAK_IN_STAGE');
  }

  return {
    isOwner: false,
    isAdmin: false,
    isBanned: false,
    basePermissions: Array.from(baseSet),
    permissions: Array.from(resolved),
    appliedOverrideRoleIds,
    canView: resolved.has('VIEW_CHANNEL'),
    canSend: resolved.has('SEND_MESSAGES'),
    canCreateThread: resolved.has('CREATE_THREADS'),
    canSendInThread: resolved.has('SEND_IN_THREADS'),
    canManageMessages: resolved.has('MANAGE_MESSAGES'),
    canManageChannels: resolved.has('MANAGE_CHANNELS'),
    canManageRoles: resolved.has('MANAGE_ROLES'),
    canModerateMembers:
      resolved.has('KICK_MEMBERS') ||
      resolved.has('BAN_MEMBERS') ||
      resolved.has('MUTE_MEMBERS'),
    canModerateThreads: resolved.has('MODERATE_THREADS'),
  };
}
