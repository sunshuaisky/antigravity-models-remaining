import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { roundTo } from '../shared/format.js';
import type {
  CategoryId,
  ContextWindowInfo,
  CurrentConversationMetrics,
  DailyActivityPoint,
  ModelUsageEntry,
  PersonalUsageStats,
  QuotaStatus,
  SubtaskItem,
  SubtasksSummary,
  TelemetrySnapshot,
  TopConversationEntry,
} from '../shared/types.js';

const execFileAsync = promisify(execFile);

interface ModelPricing {
  inputPerMillion: number;
  cacheReadPerMillion: number;
  outputPerMillion: number;
  contextWindowTokens: number;
  category: CategoryId | 'other';
}

interface RawSummaryRow {
  conversation_id: string;
  title?: string;
  preview?: string;
  step_count?: number;
  last_modified_time?: string;
  status?: string;
  parent_conversation_id?: string;
  agent_name?: string;
  not_fully_idle?: number;
  killed?: number;
}

interface DailyConvUsage {
  totalTokens: number;
  inputTokens: number;
  cacheReadTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
  turns: number;
}

interface ModelConvUsage {
  turns: number;
  totalTokens: number;
  outputTokens: number;
  estimatedCostUsd: number;
}

interface ParsedTranscript {
  conversationId: string;
  mtimeMs: number;
  firstUserPrompt: string | null;
  lastActiveAt: string | null;
  latestModelId: string | null;
  totalInputTokens: number;
  totalCacheReadTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  estimatedCostUsd: number;
  turns: number;
  latestContextTokens: number;
  compactionCount: number;
  lastCompactedAt: string | null;
  avgTokensPerSec: number | null;
  latestTokensPerSec: number | null;
  byDate: Record<string, DailyConvUsage>;
  byModel: Record<string, ModelConvUsage>;
}

const TRANSCRIPT_SCAN_CONCURRENCY = 24;
const transcriptCache = new Map<string, { mtimeMs: number; size: number; parsed: ParsedTranscript }>();

function recordUsageBuckets(
  byDate: Record<string, DailyConvUsage>,
  byModel: Record<string, ModelConvUsage>,
  params: {
    dateMs: number | null;
    modelId: string | null;
    inTok: number;
    cacheTok: number;
    outTok: number;
    cost: number;
    countAsTurn: boolean;
  }
): void {
  const { dateMs, modelId, inTok, cacheTok, outTok, cost, countAsTurn } = params;
  const turnTotal = inTok + cacheTok + outTok;

  if (dateMs) {
    const dateKey = formatLocalDateKey(new Date(dateMs));
    const day = (byDate[dateKey] ??= {
      totalTokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      turns: 0,
    });
    day.totalTokens += turnTotal;
    day.inputTokens += inTok;
    day.cacheReadTokens += cacheTok;
    day.outputTokens += outTok;
    day.estimatedCostUsd += cost;
    if (countAsTurn) day.turns += 1;
  }

  if (modelId && modelId !== 'unknown') {
    const ms = (byModel[modelId] ??= {
      turns: 0,
      totalTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
    });
    ms.totalTokens += turnTotal;
    ms.outputTokens += outTok;
    ms.estimatedCostUsd += cost;
    if (countAsTurn) ms.turns += 1;
  }
}

export function resolveAppDataDir(): string {
  const fromEnv = process.env.ANTIGRAVITY_APP_DATA_DIR?.trim();
  if (fromEnv) return fromEnv;
  return path.join(os.homedir(), '.gemini', 'antigravity');
}

export function formatLocalDateKey(date: Date): string {
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function getModelSpec(modelId: string | null): ModelPricing {
  const id = (modelId ?? '').toLowerCase();
  if (id.includes('claude') && id.includes('opus')) {
    return {
      inputPerMillion: 15.0,
      cacheReadPerMillion: 1.5,
      outputPerMillion: 75.0,
      contextWindowTokens: 200_000,
      category: 'claude-and-gpt',
    };
  }
  if (id.includes('claude') && id.includes('haiku')) {
    return {
      inputPerMillion: 0.8,
      cacheReadPerMillion: 0.08,
      outputPerMillion: 4.0,
      contextWindowTokens: 200_000,
      category: 'claude-and-gpt',
    };
  }
  if (id.includes('claude')) {
    return {
      inputPerMillion: 3.0,
      cacheReadPerMillion: 0.3,
      outputPerMillion: 15.0,
      contextWindowTokens: 200_000,
      category: 'claude-and-gpt',
    };
  }
  if (id.includes('gpt') || id.includes('openai') || id.includes('o1') || id.includes('o3')) {
    return {
      inputPerMillion: 1.0,
      cacheReadPerMillion: 0.1,
      outputPerMillion: 4.0,
      contextWindowTokens: 128_000,
      category: 'claude-and-gpt',
    };
  }
  if (id.includes('hydrogen') || id.includes('flash') || id.includes('lite')) {
    return {
      inputPerMillion: 0.3,
      cacheReadPerMillion: 0.03,
      outputPerMillion: 2.5,
      contextWindowTokens: 512_000,
      category: 'gemini',
    };
  }
  if (id.includes('gemini') || id.includes('orchestrator')) {
    return {
      inputPerMillion: 2.0,
      cacheReadPerMillion: 0.2,
      outputPerMillion: 12.0,
      contextWindowTokens: 512_000,
      category: 'gemini',
    };
  }
  return {
    inputPerMillion: 2.0,
    cacheReadPerMillion: 0.2,
    outputPerMillion: 12.0,
    contextWindowTokens: 512_000,
    category: 'other',
  };
}

export function formatModelDisplayName(modelId: string | null): string {
  if (!modelId) return 'Unknown Model';
  const raw = modelId.trim();
  if (!raw) return 'Unknown Model';

  const normalized = raw.toLowerCase();
  const known: Record<string, string> = {
    'gemini-4-neon-xhigh': 'Gemini 4 Neon (XHigh)',
    'gemini-4-neon-high': 'Gemini 4 Neon (High)',
    'gemini-4-neon-medium': 'Gemini 4 Neon (Medium)',
    'gemini-4-neon-low': 'Gemini 4 Neon (Low)',
    'gemini-4-carbon-high': 'Gemini 4 Carbon (High)',
    'gemini-4-carbon-medium': 'Gemini 4 Carbon (Medium)',
    'gemini-4-carbon-low': 'Gemini 4 Carbon (Low)',
    'gemini-4-argon-high': 'Gemini 4 Argon (High)',
    'gemini-4-argon-medium': 'Gemini 4 Argon (Medium)',
    'gemini-4-argon-low': 'Gemini 4 Argon (Low)',
    'gemini-4-hydrogen-tiered-high': 'Gemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-tiered-medium': 'Gemini 4 Hydrogen (Medium)',
    'gemini-4-hydrogen-tiered-low': 'Gemini 4 Hydrogen (Low)',
    'gemini-4-hydrogen-high': 'Gemini 4 Hydrogen (High)',
    'gemini-4-hydrogen-medium': 'Gemini 4 Hydrogen (Medium)',
    'gemini-4-hydrogen-low': 'Gemini 4 Hydrogen (Low)',
    'gemini-3.8-flash-high': 'Gemini 3.8 Flash (High)',
    'gemini-3.8-flash-medium': 'Gemini 3.8 Flash (Medium)',
    'gemini-3.8-flash-low': 'Gemini 3.8 Flash (Low)',
    'claude-opus-5-5-high': 'Claude Opus 5.5 (High)',
    'claude-opus-5-5-medium': 'Claude Opus 5.5 (Medium)',
    'claude-opus-5-5-low': 'Claude Opus 5.5 (Low)',
    'claude-sonnet-5-5-high': 'Claude Sonnet 5.5 (High)',
    'claude-sonnet-5-5-medium': 'Claude Sonnet 5.5 (Medium)',
    'claude-sonnet-5-5-low': 'Claude Sonnet 5.5 (Low)',
    'gpt-oss-120b-medium': 'GPT-OSS 120B (Medium)',
  };
  if (known[normalized]) return known[normalized];

  // Generic formatter
  const parts = raw.split('-').filter(Boolean);
  const effortMap: Record<string, string> = {
    xhigh: 'XHigh',
    high: 'High',
    medium: 'Medium',
    low: 'Low',
  };
  let effort: string | null = null;
  if (parts.length > 1 && effortMap[parts[parts.length - 1].toLowerCase()]) {
    effort = effortMap[parts.pop()!.toLowerCase()];
  }
  const cleaned = parts
    .filter((p) => p.toLowerCase() !== 'tiered')
    .map((p) => {
      const low = p.toLowerCase();
      if (low === 'gpt') return 'GPT';
      if (low === 'oss') return 'OSS';
      if (/^\d+b$/i.test(p)) return p.toUpperCase();
      return p.charAt(0).toUpperCase() + p.slice(1);
    });
  const base = cleaned.join(' ');
  return effort ? `${base} (${effort})` : base;
}

function estimateTurnCostUsd(
  modelId: string | null,
  inputTokens: number,
  cacheReadTokens: number,
  outputTokens: number
): number {
  const spec = getModelSpec(modelId);
  return (
    (inputTokens * spec.inputPerMillion +
      cacheReadTokens * spec.cacheReadPerMillion +
      outputTokens * spec.outputPerMillion) /
    1_000_000
  );
}

function classifyContextStatus(usagePercent: number): QuotaStatus {
  if (Number.isNaN(usagePercent)) return 'unknown';
  if (usagePercent >= 90) return 'exhausted';
  if (usagePercent >= 75) return 'low';
  if (usagePercent >= 55) return 'moderate';
  return 'healthy';
}

function cleanUserPromptTitle(rawContent: unknown): string | null {
  if (typeof rawContent !== 'string') return null;
  let text = rawContent;
  const reqMatch = text.match(/<USER_REQUEST>\s*([\s\S]*?)\s*<\/USER_REQUEST>/i);
  if (reqMatch && reqMatch[1]) {
    text = reqMatch[1];
  }
  const firstLine = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .find((l) => l.length > 0 && !l.startsWith('<'));
  if (!firstLine) return null;
  return firstLine.length > 64 ? `${firstLine.slice(0, 63)}…` : firstLine;
}

function truncateTitle(text: string, maxLen = 64): string {
  const trimmed = text.replace(/\s+/g, ' ').trim();
  if (!trimmed) return '';
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen - 1)}…` : trimmed;
}

function parseTimestampMs(raw: unknown): number | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  // Normalize SQLite datetime like "2026-11-27 15:15:33.440478+00:00"
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const ms = Date.parse(normalized);
  return Number.isNaN(ms) ? null : ms;
}

interface NodeSqliteDatabase {
  exec(sql: string): void;
  prepare(sql: string): { all(): unknown[] };
  close(): void;
}

interface NodeSqliteModule {
  DatabaseSync: new (
    location: string,
    options?: { open?: boolean; readOnly?: boolean }
  ) => NodeSqliteDatabase;
}

let nodeSqliteLoader: Promise<NodeSqliteModule | null> | null = null;

function loadNodeSqlite(): Promise<NodeSqliteModule | null> {
  if (!nodeSqliteLoader) {
    nodeSqliteLoader = import('node:sqlite')
      .then((mod) =>
        mod && typeof (mod as unknown as NodeSqliteModule).DatabaseSync === 'function'
          ? (mod as unknown as NodeSqliteModule)
          : null
      )
      .catch(() => null);
  }
  return nodeSqliteLoader;
}

const CONVERSATION_SUMMARIES_SELECT_SQL =
  'SELECT conversation_id, title, preview, step_count, last_modified_time, status, parent_conversation_id, agent_name, not_fully_idle, killed FROM conversation_summaries ORDER BY last_modified_time DESC LIMIT 500;';

async function querySummariesWithNodeSqlite(dbPath: string): Promise<RawSummaryRow[] | null> {
  const sqliteMod = await loadNodeSqlite();
  if (!sqliteMod) return null;

  const openAndQuery = (location: string): RawSummaryRow[] => {
    const db = new sqliteMod.DatabaseSync(location, { readOnly: true });
    try {
      db.exec('PRAGMA busy_timeout = 1200; PRAGMA query_only = ON;');
      const rows = db.prepare(CONVERSATION_SUMMARIES_SELECT_SQL).all();
      return Array.isArray(rows) ? (rows as RawSummaryRow[]) : [];
    } finally {
      db.close();
    }
  };

  try {
    return openAndQuery(dbPath);
  } catch {
    // Fallback for strict read-only sandboxes where SQLite cannot open WAL/SHM sidecars
    try {
      const immutableUri = `${pathToFileURL(dbPath).href}?mode=ro&immutable=1`;
      return openAndQuery(immutableUri);
    } catch {
      return [];
    }
  }
}

async function querySummariesWithCliFallback(dbPath: string): Promise<RawSummaryRow[]> {
  const sql = `PRAGMA query_only = ON; ${CONVERSATION_SUMMARIES_SELECT_SQL}`;
  try {
    const { stdout } = await execFileAsync(
      'sqlite3',
      ['-cmd', '.timeout 1200', '-json', dbPath, sql],
      { maxBuffer: 8 * 1024 * 1024, timeout: 3000 }
    );
    const trimmed = stdout.trim();
    if (!trimmed) return [];
    const parsed = JSON.parse(trimmed);
    return Array.isArray(parsed) ? (parsed as RawSummaryRow[]) : [];
  } catch {
    try {
      const immutableUri = `${pathToFileURL(dbPath).href}?mode=ro&immutable=1`;
      const { stdout } = await execFileAsync('sqlite3', ['-json', immutableUri, sql], {
        maxBuffer: 8 * 1024 * 1024,
        timeout: 3000,
      });
      const trimmed = stdout.trim();
      if (!trimmed) return [];
      const parsed = JSON.parse(trimmed);
      return Array.isArray(parsed) ? (parsed as RawSummaryRow[]) : [];
    } catch {
      return [];
    }
  }
}

async function queryConversationSummaries(appDataDir: string): Promise<RawSummaryRow[]> {
  const dbPath = path.join(appDataDir, 'conversation_summaries.db');
  try {
    await fs.access(dbPath);
  } catch {
    return [];
  }

  // Primary cross-platform path: built-in node:sqlite (Node 22.5+, zero external binaries)
  const nativeRows = await querySummariesWithNodeSqlite(dbPath);
  if (nativeRows !== null) {
    return nativeRows;
  }

  // Compatibility fallback for Node 20 environments that have sqlite3 CLI installed
  return querySummariesWithCliFallback(dbPath);
}

async function parseTranscriptFile(
  conversationId: string,
  filePath: string
): Promise<ParsedTranscript | null> {
  let st: { mtimeMs: number; size: number };
  try {
    const stat = await fs.stat(filePath);
    st = { mtimeMs: stat.mtimeMs, size: stat.size };
  } catch {
    return null;
  }

  const cached = transcriptCache.get(filePath);
  if (cached && cached.mtimeMs === st.mtimeMs && cached.size === st.size) {
    return cached.parsed;
  }

  let rawText: string;
  try {
    rawText = await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }

  const lines = rawText.split('\n');
  const entries: Array<Record<string, unknown>> = [];
  for (const line of lines) {
    const t = line.trim();
    if (!t) continue;
    try {
      const obj = JSON.parse(t) as Record<string, unknown>;
      if (obj && typeof obj === 'object') {
        entries.push(obj);
      }
    } catch {
      // Skip incomplete trailing line while being appended
    }
  }

  let firstUserPrompt: string | null = null;
  let lastActiveMs = 0;
  let lastActiveAt: string | null = null;
  let latestModelId: string | null = null;
  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let estimatedCostUsd = 0;
  let turns = 0;
  let latestContextTokens = 0;
  let compactionCount = 0;
  let lastCompactedAt: string | null = null;

  let speedTotalOut = 0;
  let speedTotalSec = 0;
  let latestTokensPerSec: number | null = null;

  const byDate: Record<string, DailyConvUsage> = {};
  const byModel: Record<string, ModelConvUsage> = {};

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i];
    const type = typeof entry.type === 'string' ? entry.type : '';
    const createdAt = typeof entry.created_at === 'string' ? entry.created_at : null;
    const tsMs = parseTimestampMs(createdAt);
    if (tsMs && tsMs >= lastActiveMs) {
      lastActiveMs = tsMs;
      lastActiveAt = createdAt;
    }

    if (!firstUserPrompt && type === 'USER_INPUT') {
      firstUserPrompt = cleanUserPromptTitle(entry.content);
    }

    if (type === 'CHECKPOINT') {
      compactionCount += 1;
      if (createdAt) lastCompactedAt = createdAt;
      const ckptIn = typeof entry.input_tokens === 'number' ? Math.max(0, entry.input_tokens) : 0;
      const ckptCache =
        typeof entry.cache_read_tokens === 'number' ? Math.max(0, entry.cache_read_tokens) : 0;
      const ckptOut =
        typeof entry.output_tokens === 'number' ? Math.max(0, entry.output_tokens) : 0;
      if (ckptIn > 0 || ckptCache > 0 || ckptOut > 0) {
        const cost = estimateTurnCostUsd(latestModelId, ckptIn, ckptCache, ckptOut);
        totalInputTokens += ckptIn;
        totalCacheReadTokens += ckptCache;
        totalOutputTokens += ckptOut;
        estimatedCostUsd += cost;
        recordUsageBuckets(byDate, byModel, {
          dateMs: tsMs,
          modelId: latestModelId,
          inTok: ckptIn,
          cacheTok: ckptCache,
          outTok: ckptOut,
          cost,
          countAsTurn: false,
        });
      }
      // After compaction, context drops until the next PLANNER_RESPONSE reports the compacted prompt size
      latestContextTokens = ckptOut > 0 ? ckptOut : 0;
      continue;
    }

    if (type === 'PLANNER_RESPONSE') {
      const modelId =
        typeof entry.model === 'string' && entry.model.trim() ? entry.model.trim() : null;
      if (modelId) latestModelId = modelId;
      const effectiveModel = modelId ?? latestModelId;

      const inTok = typeof entry.input_tokens === 'number' ? Math.max(0, entry.input_tokens) : 0;
      const cacheTok =
        typeof entry.cache_read_tokens === 'number' ? Math.max(0, entry.cache_read_tokens) : 0;
      const outTok = typeof entry.output_tokens === 'number' ? Math.max(0, entry.output_tokens) : 0;

      const turnTotal = inTok + cacheTok + outTok;
      if (turnTotal > 0 || modelId) {
        turns += 1;
        totalInputTokens += inTok;
        totalCacheReadTokens += cacheTok;
        totalOutputTokens += outTok;
        const cost = estimateTurnCostUsd(effectiveModel, inTok, cacheTok, outTok);
        estimatedCostUsd += cost;

        const promptCtx = inTok + cacheTok;
        if (promptCtx > 0) {
          latestContextTokens = promptCtx;
        }

        recordUsageBuckets(byDate, byModel, {
          dateMs: tsMs ?? st.mtimeMs,
          modelId: effectiveModel,
          inTok,
          cacheTok,
          outTok,
          cost,
          countAsTurn: true,
        });

        // Calculate generation throughput (tok/s) when next non-user step marks completion
        if (outTok >= 15 && tsMs && i + 1 < entries.length) {
          const next = entries[i + 1];
          const nextType = typeof next.type === 'string' ? next.type : '';
          if (nextType && nextType !== 'USER_INPUT') {
            const nextMs = parseTimestampMs(next.created_at);
            if (nextMs !== null) {
              const dtSec = (nextMs - tsMs) / 1000;
              if (dtSec >= 0.5 && dtSec <= 600) {
                const tps = outTok / dtSec;
                if (tps >= 1 && tps <= 2000) {
                  speedTotalOut += outTok;
                  speedTotalSec += dtSec;
                  latestTokensPerSec = roundTo(tps, 1);
                }
              }
            }
          }
        }
      }
    }
  }

  const parsed: ParsedTranscript = {
    conversationId,
    mtimeMs: st.mtimeMs,
    firstUserPrompt,
    lastActiveAt: lastActiveAt ?? new Date(st.mtimeMs).toISOString(),
    latestModelId,
    totalInputTokens,
    totalCacheReadTokens,
    totalOutputTokens,
    totalTokens: totalInputTokens + totalCacheReadTokens + totalOutputTokens,
    estimatedCostUsd,
    turns,
    latestContextTokens,
    compactionCount,
    lastCompactedAt,
    avgTokensPerSec:
      speedTotalSec > 0 ? Math.round((speedTotalOut / speedTotalSec) * 10) / 10 : null,
    latestTokensPerSec,
    byDate,
    byModel,
  };

  transcriptCache.set(filePath, { mtimeMs: st.mtimeMs, size: st.size, parsed });
  return parsed;
}

async function scanAllTranscripts(appDataDir: string): Promise<Map<string, ParsedTranscript>> {
  const brainDir = path.join(appDataDir, 'brain');
  const result = new Map<string, ParsedTranscript>();

  let entries: Array<{ name: string; isDirectory: () => boolean }>;
  try {
    entries = await fs.readdir(brainDir, { withFileTypes: true });
  } catch {
    return result;
  }

  const dirs = entries.filter((e) => e.isDirectory());
  const seenPaths = new Set<string>();
  let cursor = 0;

  const workerCount = Math.min(TRANSCRIPT_SCAN_CONCURRENCY, dirs.length);
  await Promise.all(
    Array.from({ length: workerCount }, async () => {
      while (cursor < dirs.length) {
        const dir = dirs[cursor++];
        const convId = dir.name;
        const transcriptPath = path.join(
          brainDir,
          convId,
          '.system_generated',
          'logs',
          'transcript.jsonl'
        );
        seenPaths.add(transcriptPath);
        const parsed = await parseTranscriptFile(convId, transcriptPath);
        if (parsed) {
          result.set(convId, parsed);
        }
      }
    })
  );

  // Prune evicted/deleted conversation files under this brainDir so long-lived servers never leak cache memory
  const brainPrefix = `${brainDir}${path.sep}`;
  for (const cachedPath of transcriptCache.keys()) {
    if (cachedPath.startsWith(brainPrefix) && !seenPaths.has(cachedPath)) {
      transcriptCache.delete(cachedPath);
    }
  }

  return result;
}

function isRowRunning(row: RawSummaryRow): boolean {
  if (row.killed === 1) return false;
  const st = (row.status ?? '').toUpperCase();
  if (st.includes('RUNNING') || st.includes('ACTIVE')) return true;
  if (row.not_fully_idle === 1) return true;
  return false;
}

function resolveRootConversationId(
  convId: string,
  summaryById: Map<string, RawSummaryRow>
): string {
  let current = convId;
  const seen = new Set<string>();
  while (current && !seen.has(current)) {
    seen.add(current);
    const row = summaryById.get(current);
    const parent = row?.parent_conversation_id?.trim();
    if (!parent) return current;
    current = parent;
  }
  return current;
}

function pickTitle(
  convId: string,
  summary: RawSummaryRow | undefined,
  transcript: ParsedTranscript | undefined
): string {
  const sTitle = summary?.title ? truncateTitle(summary.title) : '';
  if (sTitle) return sTitle;
  const sPreview = summary?.preview ? truncateTitle(summary.preview) : '';
  if (sPreview) return sPreview;
  if (transcript?.firstUserPrompt) return transcript.firstUserPrompt;
  return `对话 ${convId.slice(0, 8)}`;
}

function computeActivityLevel(tokens: number, maxTokens: number): 0 | 1 | 2 | 3 | 4 {
  if (tokens <= 0 || maxTokens <= 0) return 0;
  const ratio = tokens / maxTokens;
  if (ratio >= 0.72) return 4;
  if (ratio >= 0.42) return 3;
  if (ratio >= 0.16) return 2;
  return 1;
}

export interface CollectTelemetryOptions {
  appDataDir?: string;
  preferredConversationId?: string | null;
  now?: Date;
}

export async function collectLocalTelemetry(
  options: CollectTelemetryOptions = {}
): Promise<TelemetrySnapshot> {
  const appDataDir = options.appDataDir ?? resolveAppDataDir();
  const now = options.now ?? new Date();
  const preferredId =
    options.preferredConversationId?.trim() ||
    process.env.ANTIGRAVITY_CONVERSATION_ID?.trim() ||
    null;

  const [summaryRows, transcripts] = await Promise.all([
    queryConversationSummaries(appDataDir),
    scanAllTranscripts(appDataDir),
  ]);

  const summaryById = new Map<string, RawSummaryRow>();
  for (const row of summaryRows) {
    if (row.conversation_id) {
      summaryById.set(row.conversation_id, row);
    }
  }

  // 1. Determine current top-level conversation
  let activeConvId: string | null = null;
  if (preferredId) {
    const rootId = resolveRootConversationId(preferredId, summaryById);
    if (transcripts.has(rootId) || summaryById.has(rootId)) {
      activeConvId = rootId;
    } else if (transcripts.has(preferredId) || summaryById.has(preferredId)) {
      activeConvId = preferredId;
    }
  }

  if (!activeConvId) {
    // Prefer running top-level conversation with most recent activity
    const topLevelRows = summaryRows.filter((r) => !(r.parent_conversation_id ?? '').trim());
    const runningTop = topLevelRows.find((r) => isRowRunning(r));
    if (runningTop) {
      activeConvId = runningTop.conversation_id;
    } else if (topLevelRows.length > 0) {
      // Pick the most recently modified top-level conversation that has a transcript (or first one)
      const withTranscript = topLevelRows.find((r) => transcripts.has(r.conversation_id));
      activeConvId = (withTranscript ?? topLevelRows[0]).conversation_id;
    }
  }

  if (!activeConvId && transcripts.size > 0) {
    let newest: ParsedTranscript | null = null;
    for (const tr of transcripts.values()) {
      if (!newest || tr.mtimeMs > newest.mtimeMs) {
        newest = tr;
      }
    }
    activeConvId = newest?.conversationId ?? null;
  }

  // 2. Build CurrentConversationMetrics
  let currentConversation: CurrentConversationMetrics | null = null;
  if (activeConvId) {
    const summary = summaryById.get(activeConvId);
    const tr = transcripts.get(activeConvId);
    const modelId = tr?.latestModelId ?? null;
    const spec = getModelSpec(modelId);
    const usedCtx = tr?.latestContextTokens ?? 0;
    const limitCtx = spec.contextWindowTokens;
    const usagePct =
      limitCtx > 0 ? Math.round(Math.min(100, (usedCtx / limitCtx) * 100) * 10) / 10 : 0;

    const context: ContextWindowInfo = {
      usedTokens: usedCtx,
      windowLimitTokens: limitCtx,
      usagePercent: usagePct,
      status: classifyContextStatus(usagePct),
      compacted: (tr?.compactionCount ?? 0) > 0,
      compactionCount: tr?.compactionCount ?? 0,
      lastCompactedAt: tr?.lastCompactedAt ?? null,
    };

    const totalPrompt = (tr?.totalInputTokens ?? 0) + (tr?.totalCacheReadTokens ?? 0);
    const cacheHitRate =
      totalPrompt > 0
        ? Math.round(((tr?.totalCacheReadTokens ?? 0) / totalPrompt) * 1000) / 10
        : null;

    let status: 'running' | 'idle' | 'unknown' = 'unknown';
    if (summary) {
      status = isRowRunning(summary) ? 'running' : 'idle';
    } else if (tr) {
      status = Date.now() - tr.mtimeMs < 60_000 ? 'running' : 'idle';
    }

    currentConversation = {
      conversationId: activeConvId,
      title: pickTitle(activeConvId, summary, tr),
      modelId,
      modelDisplayName: formatModelDisplayName(modelId),
      status,
      updatedAt: tr?.lastActiveAt ?? summary?.last_modified_time ?? null,
      totalTokens: tr?.totalTokens ?? 0,
      inputTokens: tr?.totalInputTokens ?? 0,
      cacheReadTokens: tr?.totalCacheReadTokens ?? 0,
      outputTokens: tr?.totalOutputTokens ?? 0,
      cacheHitRate,
      turns: tr?.turns ?? 0,
      estimatedCostUsd: Math.round((tr?.estimatedCostUsd ?? 0) * 10000) / 10000,
      avgTokensPerSec: tr?.avgTokensPerSec ?? null,
      latestTokensPerSec: tr?.latestTokensPerSec ?? null,
      context,
    };
  }

  // 3. Build SubtasksSummary (both current conversation & global)
  const childRows = summaryRows.filter((r) => Boolean(r.parent_conversation_id?.trim()));
  let globalRunningCount = 0;
  let globalCompletedCount = 0;
  const currentItems: SubtaskItem[] = [];
  let runningCount = 0;
  let completedCount = 0;
  let killedCount = 0;

  for (const row of childRows) {
    const parentId = row.parent_conversation_id!.trim();
    const rootId = resolveRootConversationId(row.conversation_id, summaryById);
    const itemStatus: 'running' | 'completed' | 'killed' =
      row.killed === 1 ? 'killed' : isRowRunning(row) ? 'running' : 'completed';

    if (itemStatus === 'running') globalRunningCount += 1;
    else if (itemStatus === 'completed') globalCompletedCount += 1;

    if (activeConvId && (parentId === activeConvId || rootId === activeConvId)) {
      if (itemStatus === 'running') runningCount += 1;
      else if (itemStatus === 'killed') killedCount += 1;
      else completedCount += 1;

      currentItems.push({
        id: row.conversation_id,
        agentName: row.agent_name?.trim() || 'subagent',
        title: pickTitle(row.conversation_id, row, transcripts.get(row.conversation_id)),
        status: itemStatus,
        stepCount: typeof row.step_count === 'number' ? row.step_count : 0,
        updatedAt: row.last_modified_time ?? null,
        parentConversationId: parentId,
      });
    }
  }

  // Sort subtasks: running first, then most recent
  currentItems.sort((a, b) => {
    if (a.status === 'running' && b.status !== 'running') return -1;
    if (b.status === 'running' && a.status !== 'running') return 1;
    return (parseTimestampMs(b.updatedAt) ?? 0) - (parseTimestampMs(a.updatedAt) ?? 0);
  });

  const subtasks: SubtasksSummary = {
    runningCount,
    completedCount,
    killedCount,
    totalCount: runningCount + completedCount + killedCount,
    items: currentItems.slice(0, 8),
    globalRunningCount,
    globalCompletedCount,
    globalTotalCount: childRows.length,
  };

  // 4. Build PersonalUsageStats (Today, 30-Day Activity, Most Used Models, Top Conversations)
  const todayKey = formatLocalDateKey(now);
  const dateKeys30: string[] = [];
  const dayAggMap = new Map<
    string,
    {
      totalTokens: number;
      inputTokens: number;
      cacheReadTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
      turns: number;
      convSet: Set<string>;
    }
  >();

  for (let offset = 29; offset >= 0; offset--) {
    const d = new Date(now.getFullYear(), now.getMonth(), now.getDate() - offset);
    const key = formatLocalDateKey(d);
    dateKeys30.push(key);
    dayAggMap.set(key, {
      totalTokens: 0,
      inputTokens: 0,
      cacheReadTokens: 0,
      outputTokens: 0,
      estimatedCostUsd: 0,
      turns: 0,
      convSet: new Set(),
    });
  }

  const modelAggMap = new Map<
    string,
    { turns: number; totalTokens: number; outputTokens: number; estimatedCostUsd: number }
  >();

  // Roll child conversations into their root conversation for topConversations leaderboard
  const rootConvAggMap = new Map<
    string,
    {
      conversationId: string;
      totalTokens: number;
      outputTokens: number;
      estimatedCostUsd: number;
      turns: number;
      compactionCount: number;
      lastActiveMs: number;
      lastActiveAt: string | null;
      latestModelId: string | null;
    }
  >();

  const convSet30 = new Set<string>();

  for (const [convId, tr] of transcripts.entries()) {
    const rootId = resolveRootConversationId(convId, summaryById);

    // Aggregate 30-day daily stats
    for (const [dateKey, dayVal] of Object.entries(tr.byDate)) {
      const bucket = dayAggMap.get(dateKey);
      if (bucket) {
        bucket.totalTokens += dayVal.totalTokens;
        bucket.inputTokens += dayVal.inputTokens;
        bucket.cacheReadTokens += dayVal.cacheReadTokens;
        bucket.outputTokens += dayVal.outputTokens;
        bucket.estimatedCostUsd += dayVal.estimatedCostUsd;
        bucket.turns += dayVal.turns;
        if (dayVal.turns > 0 || dayVal.totalTokens > 0) {
          bucket.convSet.add(rootId);
          convSet30.add(rootId);
        }
      }
    }

    // Aggregate model stats across all transcripts
    for (const [modelId, mVal] of Object.entries(tr.byModel)) {
      const existing = modelAggMap.get(modelId) ?? {
        turns: 0,
        totalTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
      };
      existing.turns += mVal.turns;
      existing.totalTokens += mVal.totalTokens;
      existing.outputTokens += mVal.outputTokens;
      existing.estimatedCostUsd += mVal.estimatedCostUsd;
      modelAggMap.set(modelId, existing);
    }

    // Aggregate top conversations (rolled up to root)
    if (tr.totalTokens > 0 || tr.turns > 0) {
      const rootEntry = rootConvAggMap.get(rootId) ?? {
        conversationId: rootId,
        totalTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        turns: 0,
        compactionCount: 0,
        lastActiveMs: 0,
        lastActiveAt: null,
        latestModelId: null,
      };
      rootEntry.totalTokens += tr.totalTokens;
      rootEntry.outputTokens += tr.totalOutputTokens;
      rootEntry.estimatedCostUsd += tr.estimatedCostUsd;
      rootEntry.turns += tr.turns;
      rootEntry.compactionCount += tr.compactionCount;
      const actMs = parseTimestampMs(tr.lastActiveAt) ?? tr.mtimeMs;
      if (actMs >= rootEntry.lastActiveMs) {
        rootEntry.lastActiveMs = actMs;
        rootEntry.lastActiveAt = tr.lastActiveAt;
      }
      if (convId === rootId && tr.latestModelId) {
        rootEntry.latestModelId = tr.latestModelId;
      } else if (!rootEntry.latestModelId && tr.latestModelId) {
        rootEntry.latestModelId = tr.latestModelId;
      }
      rootConvAggMap.set(rootId, rootEntry);
    }
  }

  let maxDailyTokens = 0;
  for (const key of dateKeys30) {
    const b = dayAggMap.get(key)!;
    if (b.totalTokens > maxDailyTokens) maxDailyTokens = b.totalTokens;
  }

  let activeDays = 0;
  let total30Tokens = 0;
  let total30Cost = 0;
  let total30Turns = 0;

  const daily: DailyActivityPoint[] = dateKeys30.map((date) => {
    const b = dayAggMap.get(date)!;
    if (b.totalTokens > 0 || b.turns > 0) activeDays += 1;
    total30Tokens += b.totalTokens;
    total30Cost += b.estimatedCostUsd;
    total30Turns += b.turns;
    return {
      date,
      totalTokens: b.totalTokens,
      outputTokens: b.outputTokens,
      estimatedCostUsd: Math.round(b.estimatedCostUsd * 10000) / 10000,
      turns: b.turns,
      conversations: b.convSet.size,
      level: computeActivityLevel(b.totalTokens, maxDailyTokens),
    };
  });

  // Compute current active streak ending today (or yesterday if today not yet active)
  let currentStreakDays = 0;
  for (let i = daily.length - 1; i >= 0; i--) {
    if (daily[i].totalTokens > 0 || daily[i].turns > 0) {
      currentStreakDays += 1;
    } else if (i === daily.length - 1) {
      // Allow streak to continue if yesterday was active
      continue;
    } else {
      break;
    }
  }

  const todayBucket = dayAggMap.get(todayKey)!;

  // Build ranked models
  const totalModelTokens = Array.from(modelAggMap.values()).reduce(
    (acc, v) => acc + v.totalTokens,
    0
  );
  const totalModelTurns = Array.from(modelAggMap.values()).reduce((acc, v) => acc + v.turns, 0);

  const topModels: ModelUsageEntry[] = Array.from(modelAggMap.entries())
    .map(([modelId, m]) => {
      const shareBase = totalModelTokens > 0 ? m.totalTokens / totalModelTokens : totalModelTurns > 0 ? m.turns / totalModelTurns : 0;
      return {
        modelId,
        displayName: formatModelDisplayName(modelId),
        category: getModelSpec(modelId).category,
        turns: m.turns,
        totalTokens: m.totalTokens,
        outputTokens: m.outputTokens,
        estimatedCostUsd: Math.round(m.estimatedCostUsd * 10000) / 10000,
        sharePercent: Math.round(shareBase * 1000) / 10,
      };
    })
    .sort((a, b) => b.totalTokens - a.totalTokens || b.turns - a.turns)
    .slice(0, 5);

  // Build top quota-consuming conversations
  const topConversations: TopConversationEntry[] = Array.from(rootConvAggMap.values())
    .sort((a, b) => b.estimatedCostUsd - a.estimatedCostUsd || b.totalTokens - a.totalTokens)
    .slice(0, 5)
    .map((c) => ({
      conversationId: c.conversationId,
      title: pickTitle(
        c.conversationId,
        summaryById.get(c.conversationId),
        transcripts.get(c.conversationId)
      ),
      modelDisplayName: formatModelDisplayName(c.latestModelId),
      totalTokens: c.totalTokens,
      outputTokens: c.outputTokens,
      estimatedCostUsd: Math.round(c.estimatedCostUsd * 10000) / 10000,
      turns: c.turns,
      compactionCount: c.compactionCount,
      lastActiveAt: c.lastActiveAt,
    }));

  const usageStats: PersonalUsageStats = {
    today: {
      date: todayKey,
      totalTokens: todayBucket.totalTokens,
      inputTokens: todayBucket.inputTokens,
      cacheReadTokens: todayBucket.cacheReadTokens,
      outputTokens: todayBucket.outputTokens,
      estimatedCostUsd: Math.round(todayBucket.estimatedCostUsd * 10000) / 10000,
      turns: todayBucket.turns,
      conversations: todayBucket.convSet.size,
    },
    last30Days: {
      activeDays,
      currentStreakDays,
      totalTokens: total30Tokens,
      estimatedCostUsd: Math.round(total30Cost * 10000) / 10000,
      totalTurns: total30Turns,
      totalConversations: convSet30.size,
      daily,
    },
    mostUsedModel: topModels[0] ?? null,
    topModels,
    topConversations,
  };

  return {
    generatedAt: now.toISOString(),
    currentConversation,
    subtasks,
    usageStats,
  };
}
