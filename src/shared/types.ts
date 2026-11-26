export type QuotaStatus = 'healthy' | 'moderate' | 'low' | 'exhausted' | 'unknown';

export type CategoryId = 'gemini' | 'claude-and-gpt';

export interface QuotaWindow {
  available: boolean;
  remainingFraction: number | null;
  remainingPercent: number | null;
  resetTime: string | null;
  status: QuotaStatus;
  note?: string | null;
}

export interface CategoryQuotaSummary {
  id: CategoryId;
  name: string;
  shortLabel: string;
  fiveHour: QuotaWindow;
  weekly: QuotaWindow;
}

export interface PlanCreditsSummary {
  tierName: string | null;
  planName: string | null;
  availablePromptCredits: number | null;
  availableFlowCredits: number | null;
}

export interface QuotaSnapshot {
  fetchedAt: string;
  source?: 'live' | 'snapshot';
  plan: PlanCreditsSummary;
  categories: CategoryQuotaSummary[];
  stats: {
    lowestRemainingPercent: number | null;
  };
  error?: string;
}
