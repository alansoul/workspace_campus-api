/**
 * @file matching.service.ts
 * @description Deterministic 0-100 scoring engine that ranks freelancer profiles and proposals against job requirements.
 * @architecture Service in the Freelance module (`campus-api/src/modules/freelance`); stateless pure computation injected by `MarketplaceService`.
 */

import { Injectable } from '@nestjs/common';
import { ContractType, ExperienceLevel, VisibilityScope } from '@prisma/client';

/**
 * Freelancer profile attributes consumed by the match scoring algorithm.
 */
export interface MatchCandidateProfile {
  skills: string[];
  experienceLevel: string;
  hourlyRateMinor: number;
  availability: string;
  completedJobs: number;
  averageRating: number;
  universityId?: string | null;
}

/**
 * Target job criteria and budget constraints evaluated against a candidate profile.
 */
export interface MatchJobTarget {
  requiredSkills: string[];
  experienceLevel: ExperienceLevel;
  contractType: ContractType;
  hourlyRateMinor?: number | null;
  budgetMaxMinor: bigint;
  visibilityScope: VisibilityScope;
  universityId?: string | null;
}

/**
 * Total match score (0-100) paired with per-dimension subscores, human-readable reasons, and missing skills.
 */
export interface ExplainableMatchResult {
  score: number;
  breakdown: {
    skills: number;
    experience: number;
    budget: number;
    trust: number;
  };
  reasons: string[];
  missingSkills: string[];
}

/**
 * Numeric seniority ordering used to compare candidate and job experience tiers.
 */
const EXPERIENCE_RANK: Record<string, number> = {
  ENTRY: 1,
  INTERMEDIATE: 2,
  EXPERT: 3,
};

/**
 * Computes transparent, deterministic candidate-to-job compatibility scores without external AI calls.
 */
@Injectable()
export class MatchingService {
  /**
   * Deterministic, explainable match scoring engine (0-100) comparing skills,
   * seniority tier, rate/budget alignment, and campus trust context.
   */
  calculateJobMatch(
    candidate: MatchCandidateProfile,
    job: MatchJobTarget,
    proposalBidMinor?: bigint | null,
  ): ExplainableMatchResult {
    // Step 1: Score skill overlap (up to 45 pts; defaults to 25 pts when a job lists no required skills).
    const reasons: string[] = [];
    const candidateSkills = new Set(candidate.skills.map((s) => s.trim().toLowerCase()).filter(Boolean));
    const required = job.requiredSkills.map((s) => s.trim()).filter(Boolean);

    let skillScore = 25;
    const missingSkills: string[] = [];
    let matchedCount = 0;

    if (required.length > 0) {
      for (const reqSkill of required) {
        if (candidateSkills.has(reqSkill.toLowerCase())) {
          matchedCount += 1;
        } else {
          missingSkills.push(reqSkill);
        }
      }
      skillScore = Math.round((matchedCount / required.length) * 45);
      reasons.push(`${matchedCount}/${required.length} required skills matched`);
    } else {
      reasons.push('Open skill requirements');
    }

    // Step 2: Score seniority alignment (up to 20 pts; grants partial credit when one tier below target).
    const candExp = EXPERIENCE_RANK[candidate.experienceLevel] ?? 2;
    const jobExp = EXPERIENCE_RANK[job.experienceLevel] ?? 2;
    let experienceScore = 20;
    if (candExp < jobExp) {
      experienceScore = candExp === jobExp - 1 ? 10 : 4;
      reasons.push(`Experience (${candidate.experienceLevel}) is below target (${job.experienceLevel})`);
    } else {
      reasons.push(`Meets ${job.experienceLevel} experience tier`);
    }

    // Step 3: Score bid or rate alignment against the job's maximum budget or hourly target (up to 20 pts).
    let budgetScore = 15;
    if (proposalBidMinor !== undefined && proposalBidMinor !== null && job.budgetMaxMinor > 0n) {
      if (proposalBidMinor <= job.budgetMaxMinor) {
        budgetScore = 20;
        reasons.push('Bid fits within stated project budget');
      } else {
        budgetScore = 6;
        reasons.push('Bid exceeds stated maximum budget');
      }
    } else if (job.contractType === ContractType.HOURLY && job.hourlyRateMinor && candidate.hourlyRateMinor > 0) {
      if (candidate.hourlyRateMinor <= job.hourlyRateMinor) {
        budgetScore = 20;
        reasons.push('Hourly rate matches client target');
      } else if (candidate.hourlyRateMinor <= job.hourlyRateMinor * 1.25) {
        budgetScore = 12;
        reasons.push('Hourly rate within 25% of target');
      } else {
        budgetScore = 4;
        reasons.push('Hourly rate above target band');
      }
    } else if (candidate.hourlyRateMinor > 0 && job.budgetMaxMinor > 0n) {
      budgetScore = 16;
    }

    // Step 4: Score availability, completed jobs, rating >= 4.5, and shared CAMPUS university trust (capped at 15 pts).
    let trustScore = 0;
    if (candidate.availability === 'AVAILABLE' || candidate.availability === 'FULL_TIME') {
      trustScore += 6;
    } else if (candidate.availability === 'PART_TIME') {
      trustScore += 4;
    }

    if (candidate.completedJobs > 0) {
      trustScore += Math.min(5, candidate.completedJobs);
    }
    if (candidate.averageRating >= 4.5) {
      trustScore += 4;
      reasons.push(`Strong track record (${candidate.averageRating.toFixed(1)} rating)`);
    }
    if (
      job.visibilityScope === VisibilityScope.CAMPUS &&
      job.universityId &&
      candidate.universityId === job.universityId
    ) {
      trustScore = Math.min(15, trustScore + 5);
      reasons.push('Verified campus peer');
    }

    // Step 5: Clamp combined score to [0, 100] and return the explainable breakdown.
    const total = Math.max(0, Math.min(100, skillScore + experienceScore + budgetScore + trustScore));

    return {
      score: total,
      breakdown: {
        skills: skillScore,
        experience: experienceScore,
        budget: budgetScore,
        trust: trustScore,
      },
      reasons,
      missingSkills,
    };
  }
}
