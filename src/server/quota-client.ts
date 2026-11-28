import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type {
  CategoryId,
  CategoryQuotaSummary,
  PlanCreditsSummary,
  QuotaSnapshot,
  QuotaStatus,
  QuotaWindow,
  TelemetrySnapshot,
} from '../shared/types.js';
import { collectLocalTelemetry } from './telemetry.js';

export interface RawQuotaBucket {
  bucketId?: string;
  displayName?: string;
  window?: string;
  remainingFraction?: number | null;
  resetTime?: string | null;
}

export interface RawQuotaGroup {
  displayName?: string;
  description?: string;
  buckets?: RawQuotaBucket[];
}

export interface RawQuotaSummaryResponse {
  response?: {
    groups?: RawQuotaGroup[];
  };
  groups?: RawQuotaGroup[];
}

export interface RawUserStatusResponse {
  userStatus?: {
    userTier?: {
      name?: string;
    };
    planStatus?: {
      planInfo?: {
        planName?: string;
      };
      availablePromptCredits?: number;
      availableFlowCredits?: number;
    };
    cascadeModelConfigData?: {
      clientModelConfigs?: Array<{
        label?: string;
        modelId?: string;
        quotaInfo?: {
          remainingFraction?: number | null;
          resetTime?: string | null;
        } | null;
      }>;
    };
  };
}

interface CachedQuotaFile {
  version: 4;
  fetchedAt: string;
  snapshot: QuotaSnapshot;
}

const SIX_HOURS_MS = 6 * 60 * 60 * 1000;
const RPC_TIMEOUT_MS = 8000;

export function resolvePluginDataDir(): string {
  const fromEnv = process.env.PLUGIN_DATA?.trim();
  if (fromEnv) return fromEnv;
  return path.join(os.homedir(), '.gemini', 'antigravity', 'plugin_data', 'models-remaining');
}

export function resolveSnapshotCachePath(): string {
  return path.join(resolvePluginDataDir(), 'latest-quota.json');
}

export async function saveSnapshotCache(snapshot: QuotaSnapshot): Promise<string> {
  const cachePath = resolveSnapshotCachePath();
  await fs.mkdir(path.dirname(cachePath), { recursive: true });
  const payload: CachedQuotaFile = {
    version: 4,
    fetchedAt: snapshot.fetchedAt,
    snapshot,
  };
  const serialized = JSON.stringify(payload);
  const tmpPath = `${cachePath}.${process.pid}.${Date.now()}.tmp`;
  try {
    await fs.writeFile(tmpPath, serialized, { encoding: 'utf8', mode: 0o600 });
    try {
      await fs.rename(tmpPath, cachePath);
    } catch {
      // Fallback on Windows when an antivirus or concurrent reader briefly holds cachePath
      await fs.writeFile(cachePath, serialized, { encoding: 'utf8', mode: 0o600 });
      await fs.rm(tmpPath, { force: true }).catch(() => {});
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => {});
    throw err;
  }
  return cachePath;
}

export async function readSnapshotCache(): Promise<QuotaSnapshot | null> {
  try {
    const text = await fs.readFile(resolveSnapshotCachePath(), 'utf8');
    const parsed = JSON.parse(text) as { snapshot?: QuotaSnapshot };
    if (parsed?.snapshot && Array.isArray(parsed.snapshot.categories)) {
      return parsed.snapshot;
    }
    return null;
  } catch {
    return null;
  }
}

function classifyStatus(remainingFraction: number | null): QuotaStatus {
  if (remainingFraction === null || Number.isNaN(remainingFraction)) return 'unknown';
  if (remainingFraction <= 0) return 'exhausted';
  if (remainingFraction < 0.2) return 'low';
  if (remainingFraction < 0.5) return 'moderate';
  return 'healthy';
}

function roundPercent(fraction: number | null): number | null {
  if (fraction === null || Number.isNaN(fraction)) return null;
  return Math.round(Math.max(0, Math.min(1, fraction)) * 1000) / 10;
}

function classifyCategory(text: string): CategoryId | null {
  const s = text.toLowerCase();
  if (s.includes('gemini') || s.includes('orchestrator')) return 'gemini';
  if (s.includes('claude') || s.includes('gpt') || s.includes('openai') || s.includes('3p')) {
    return 'claude-and-gpt';
  }
  return null;
}

function makeUnavailableWindow(note: string): QuotaWindow {
  return {
    available: false,
    remainingFraction: null,
    remainingPercent: null,
    resetTime: null,
    status: 'unknown',
    note,
  };
}

function makeWindow(fraction: number | null, resetTime: string | null): QuotaWindow {
  if (fraction === null && !resetTime) {
    return makeUnavailableWindow('暂无数据');
  }
  const normalized = fraction ?? 0;
  return {
    available: true,
    remainingFraction: normalized,
    remainingPercent: roundPercent(normalized),
    resetTime,
    status: classifyStatus(normalized),
  };
}

function mergeWorstWindow(current: QuotaWindow | null, candidate: QuotaWindow): QuotaWindow {
  if (!candidate.available) return current ?? candidate;
  if (!current || !current.available) return candidate;
  const curFrac = current.remainingFraction ?? 2;
  const candFrac = candidate.remainingFraction ?? 2;
  return candFrac < curFrac ? candidate : current;
}

export function hasLiveLsCredentials(): boolean {
  return Boolean(
    process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || process.env.ANTIGRAVITY_LS_URL?.trim()
  );
}

function resolveLanguageServerBaseUrl(): { baseUrl: string; csrfToken: string } {
  const explicitUrl = process.env.ANTIGRAVITY_LS_URL?.trim();
  const address = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || 'localhost:5387';
  const csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || '';

  const baseUrl = explicitUrl
    ? explicitUrl.replace(/\/+$/, '')
    : /^https?:\/\//i.test(address)
      ? address.replace(/\/+$/, '')
      : `http://${address}`;

  return { baseUrl, csrfToken };
}

async function callLsRpc<T>(
  method: string,
  body: Record<string, unknown>,
  signal?: AbortSignal
): Promise<T> {
  const { baseUrl, csrfToken } = resolveLanguageServerBaseUrl();
  const url = `${baseUrl}/exa.language_server_pb.LanguageServerService/${method}`;
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Connect-Protocol-Version': '1',
  };
  if (csrfToken) {
    headers['x-codeium-csrf-token'] = csrfToken;
  }

  const timeoutSignal = AbortSignal.timeout(RPC_TIMEOUT_MS);
  const combinedSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;

  try {
    const res = await fetch(url, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
      signal: combinedSignal,
    });

    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      throw new Error(
        `Language Server ${method} returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 200)}` : ''}`
      );
    }

    return (await res.json()) as T;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const hint = !csrfToken
      ? ' (ANTIGRAVITY_CSRF_TOKEN is not set in this process environment.)'
      : '';
    throw new Error(`Failed to call ${method} at ${url}: ${message}${hint}`);
  }
}

export async function fetchLiveSnapshot(
  signal?: AbortSignal,
  options: { preferredConversationId?: string | null } = {}
): Promise<QuotaSnapshot> {
  const [summaryRes, statusRes, telemetryRes] = await Promise.allSettled([
    callLsRpc<RawQuotaSummaryResponse>('RetrieveUserQuotaSummary', {}, signal),
    callLsRpc<RawUserStatusResponse>(
      'GetUserStatus',
      {
        metadata: {
          ideName: 'antigravity',
          extensionName: 'antigravity',
          locale: 'en',
        },
      },
      signal
    ),
    collectLocalTelemetry({ preferredConversationId: options.preferredConversationId }),
  ]);

  const quotaSummary = summaryRes.status === 'fulfilled' ? summaryRes.value : null;
  const userStatus = statusRes.status === 'fulfilled' ? statusRes.value : null;
  const telemetry: TelemetrySnapshot | undefined =
    telemetryRes.status === 'fulfilled' ? telemetryRes.value : undefined;

  if (!quotaSummary && !userStatus) {
    const err =
      summaryRes.status === 'rejected'
        ? summaryRes.reason
        : statusRes.status === 'rejected'
          ? statusRes.reason
          : new Error('Unable to reach Antigravity Language Server');
    throw err instanceof Error ? err : new Error(String(err));
  }

  return buildQuotaSnapshot(quotaSummary, userStatus, {
    fetchedAt: new Date().toISOString(),
    source: 'live',
    telemetry,
  });
}

export function buildQuotaSnapshot(
  quotaSummary: RawQuotaSummaryResponse | null,
  rawUserStatus: RawUserStatusResponse | null,
  options: {
    fetchedAt?: string;
    source?: 'live' | 'snapshot';
    telemetry?: TelemetrySnapshot;
  } = {}
): QuotaSnapshot {
  const fetchedAt = options.fetchedAt ?? new Date().toISOString();
  const fetchedMs = Date.parse(fetchedAt) || Date.now();

  const userStatus = rawUserStatus?.userStatus;
  const plan: PlanCreditsSummary = {
    tierName: userStatus?.userTier?.name ?? null,
    planName: userStatus?.planStatus?.planInfo?.planName ?? null,
    availablePromptCredits:
      typeof userStatus?.planStatus?.availablePromptCredits === 'number'
        ? userStatus.planStatus.availablePromptCredits
        : null,
    availableFlowCredits:
      typeof userStatus?.planStatus?.availableFlowCredits === 'number'
        ? userStatus.planStatus.availableFlowCredits
        : null,
  };

  const buckets: Record<
    CategoryId,
    { name: string; shortLabel: string; fiveHour: QuotaWindow | null; weekly: QuotaWindow | null }
  > = {
    gemini: { name: 'Gemini', shortLabel: 'G', fiveHour: null, weekly: null },
    'claude-and-gpt': { name: 'Claude & GPT', shortLabel: 'C', fiveHour: null, weekly: null },
  };

  // Primary source: RetrieveUserQuotaSummary (exact 5h + weekly buckets)
  const summaryGroups = quotaSummary?.response?.groups ?? quotaSummary?.groups ?? [];
  for (const grp of summaryGroups) {
    const catId = classifyCategory(`${grp.displayName ?? ''} ${grp.description ?? ''}`);
    if (!catId) continue;
    const target = buckets[catId];

    for (const b of grp.buckets ?? []) {
      const winKey = `${b.window ?? ''} ${b.bucketId ?? ''} ${b.displayName ?? ''}`.toLowerCase();
      const frac =
        typeof b.remainingFraction === 'number'
          ? b.remainingFraction
          : b.resetTime
            ? 0
            : null;
      const win = makeWindow(frac, b.resetTime ?? null);

      if (winKey.includes('week')) {
        target.weekly = mergeWorstWindow(target.weekly, win);
      } else if (winKey.includes('5h') || winKey.includes('five hour')) {
        target.fiveHour = mergeWorstWindow(target.fiveHour, win);
      }
    }
  }

  // Fallback from GetUserStatus only if RetrieveUserQuotaSummary didn't populate a window
  const configs = userStatus?.cascadeModelConfigData?.clientModelConfigs ?? [];
  for (const cfg of configs) {
    const qi = cfg.quotaInfo;
    if (!qi) continue;
    const catId = classifyCategory(`${cfg.label ?? ''} ${cfg.modelId ?? ''}`);
    if (!catId) continue;
    const target = buckets[catId];
    if (target.fiveHour && target.weekly) continue;

    const frac =
      typeof qi.remainingFraction === 'number'
        ? qi.remainingFraction
        : qi.resetTime
          ? 0
          : null;
    const reset = qi.resetTime ?? null;
    if (frac === null && !reset) continue;

    const resetMs = reset ? Date.parse(reset) : Number.NaN;
    const horizonMs = Number.isNaN(resetMs) ? 0 : resetMs - fetchedMs;
    if (horizonMs > SIX_HOURS_MS) {
      if (!target.weekly) target.weekly = makeWindow(frac, reset);
    } else if (!target.fiveHour) {
      target.fiveHour = makeWindow(frac, reset);
    }
  }

  const orderedIds: CategoryId[] = ['gemini', 'claude-and-gpt'];
  const categories: CategoryQuotaSummary[] = orderedIds.map((id) => {
    const b = buckets[id];
    return {
      id,
      name: b.name,
      shortLabel: b.shortLabel,
      fiveHour: b.fiveHour ?? makeUnavailableWindow('暂无数据'),
      weekly: b.weekly ?? makeUnavailableWindow('暂无数据'),
    };
  });

  let lowestPercent: number | null = null;
  for (const cat of categories) {
    for (const w of [cat.fiveHour, cat.weekly]) {
      if (
        w.available &&
        w.remainingPercent !== null &&
        (lowestPercent === null || w.remainingPercent < lowestPercent)
      ) {
        lowestPercent = w.remainingPercent;
      }
    }
  }

  const result: QuotaSnapshot = {
    fetchedAt,
    source: options.source ?? 'live',
    plan,
    categories,
    stats: { lowestRemainingPercent: lowestPercent },
  };
  if (options.telemetry) {
    result.telemetry = options.telemetry;
  }
  return result;
}

async function attachFreshTelemetry(
  snapshot: QuotaSnapshot,
  preferredConversationId?: string | null
): Promise<QuotaSnapshot> {
  try {
    const telemetry = await collectLocalTelemetry({ preferredConversationId });
    return { ...snapshot, telemetry };
  } catch {
    return snapshot;
  }
}

export async function refreshLocalTelemetryInCache(
  preferredConversationId?: string | null
): Promise<QuotaSnapshot | null> {
  const cached = await readSnapshotCache();
  if (!cached) return null;
  const enriched = await attachFreshTelemetry(cached, preferredConversationId);
  await saveSnapshotCache(enriched);
  return enriched;
}

export async function getQuotaSnapshot(
  signal?: AbortSignal,
  options: { preferredConversationId?: string | null } = {}
): Promise<QuotaSnapshot> {
  if (hasLiveLsCredentials()) {
    try {
      const snapshot = await fetchLiveSnapshot(signal, options);
      await saveSnapshotCache(snapshot).catch(() => {});
      return snapshot;
    } catch (liveErr) {
      const cached = await readSnapshotCache();
      if (cached) {
        const enriched = await attachFreshTelemetry(cached, options.preferredConversationId);
        return { ...enriched, source: 'snapshot' };
      }
      throw liveErr;
    }
  }

  const cached = await readSnapshotCache();
  if (cached) {
    const enriched = await attachFreshTelemetry(cached, options.preferredConversationId);
    return { ...enriched, source: 'snapshot' };
  }

  throw new Error(
    'No quota snapshot synced yet. Run /models-remaining in chat (or run dist/fetch-quota.mjs from the installed models-remaining plugin directory) to sync live quota data.'
  );
}
