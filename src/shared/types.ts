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

export interface ContextWindowInfo {
  usedTokens: number;
  windowLimitTokens: number;
  usagePercent: number;
  status: QuotaStatus;
  compacted: boolean;
  compactionCount: number;
  lastCompactedAt: string | null;
}

export interface CurrentConversationMetrics {
  conversationId: string;
  title: string;
  modelId: string | null;
  modelDisplayName: string;
  status: 'running' | 'idle' | 'unknown';
  updatedAt: string | null;
  totalTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  cacheHitRate: number | null;
  turns: number;
  estimatedCostUsd: number;
  avgTokensPerSec: number | null;
  latestTokensPerSec: number | null;
  context: ContextWindowInfo;
}

export interface SubtaskItem {
  id: string;
  agentName: string;
  title: string;
  status: 'running' | 'completed' | 'killed';
  stepCount: number;
  updatedAt: string | null;
  parentConversationId: string;
}

export interface SubtasksSummary {
  runningCount: number;
  completedCount: number;
  killedCount: number;
  totalCount: number;
  items: SubtaskItem[];
  globalRunningCount: number;
  globalCompletedCount: number;
  globalTotalCount: number;
}

export interface DailyActivityPoint {
  date: string;
  totalTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  turns: number;
  conversations: number;
  level: 0 | 1 | 2 | 3 | 4;
}

export interface ModelUsageEntry {
  modelId: string;
  displayName: string;
  category: CategoryId | 'other';
  turns: number;
  totalTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  sharePercent: number;
}

export interface TopConversationEntry {
  conversationId: string;
  title: string;
  modelDisplayName: string;
  totalTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  turns: number;
  compactionCount: number;
  lastActiveAt: string | null;
}

export interface PersonalUsageStats {
  today: {
    date: string;
    totalTokens: number;
    inputTokens: number;
    cacheReadTokens: number;
    outputTokens: number;
    estimatedCostUsd: number;
    turns: number;
    conversations: number;
  };
  last30Days: {
    activeDays: number;
    currentStreakDays: number;
    totalTokens: number;
    estimatedCostUsd: number;
    totalTurns: number;
    totalConversations: number;
    daily: DailyActivityPoint[];
  };
  mostUsedModel: ModelUsageEntry | null;
  topModels: ModelUsageEntry[];
  topConversations: TopConversationEntry[];
}

export interface TelemetrySnapshot {
  generatedAt: string;
  currentConversation: CurrentConversationMetrics | null;
  subtasks: SubtasksSummary;
  usageStats: PersonalUsageStats;
}

export interface QuotaSnapshot {
  fetchedAt: string;
  source?: 'live' | 'snapshot';
  plan: PlanCreditsSummary;
  categories: CategoryQuotaSummary[];
  stats: {
    lowestRemainingPercent: number | null;
  };
  telemetry?: TelemetrySnapshot;
  error?: string;
}
