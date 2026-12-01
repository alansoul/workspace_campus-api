import { Injectable } from '@nestjs/common';
import { ContractType, ExperienceLevel, VisibilityScope } from '@prisma/client';

export interface MatchCandidateProfile {
  skills: string[];
  experienceLevel: string;
  hourlyRateMinor: number;
  availability: string;
  completedJobs: number;
  averageRating: number;
  universityId?: string | null;
}

export interface MatchJobTarget {
  requiredSkills: string[];
  experienceLevel: ExperienceLevel;
  contractType: ContractType;
  hourlyRateMinor?: number | null;
  budgetMaxMinor: bigint;
  visibilityScope: VisibilityScope;
  universityId?: string | null;
}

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

const EXPERIENCE_RANK: Record<string, number> = {
  ENTRY: 1,
  INTERMEDIATE: 2,
  EXPERT: 3,
};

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

    const candExp = EXPERIENCE_RANK[candidate.experienceLevel] ?? 2;
    const jobExp = EXPERIENCE_RANK[job.experienceLevel] ?? 2;
    let experienceScore = 20;
    if (candExp < jobExp) {
      experienceScore = candExp === jobExp - 1 ? 10 : 4;
      reasons.push(`Experience (${candidate.experienceLevel}) is below target (${job.experienceLevel})`);
    } else {
      reasons.push(`Meets ${job.experienceLevel} experience tier`);
    }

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
