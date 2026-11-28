import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import {
  formatCompactTokens,
  formatCountdown,
  formatRelativeAge,
  formatUsd,
} from '../shared/format.js';
import type {
  CategoryQuotaSummary,
  CurrentConversationMetrics,
  PersonalUsageStats,
  QuotaSnapshot,
  QuotaStatus,
  QuotaWindow,
  SubtasksSummary,
} from '../shared/types.js';

type ActiveTab = 'all' | 'quota' | 'session' | 'stats';

interface UiState {
  snapshot: QuotaSnapshot | null;
  isRefreshing: boolean;
  justRefreshed: boolean;
  autoRefreshSec: number;
  activeTab: ActiveTab;
  error: string | null;
  canSendMessage: boolean;
}

const state: UiState = {
  snapshot: null,
  isRefreshing: false,
  justRefreshed: false,
  autoRefreshSec: 15,
  activeTab: 'all',
  error: null,
  canSendMessage: false,
};

const BLOCK_COUNT = 20;
const root = document.getElementById('app')!;
const app = new App({ name: 'Models Limit Remaining', version: '1.2.0' }, {});

let autoRefreshTimer: number | null = null;
let countdownTimer: number | null = null;
let initialDataReceived = false;
let lastRenderedSignature = '';

const ICONS = {
  brand: `<svg viewBox="0 0 24 24" width="16" height="16" fill="none" aria-hidden="true"><path d="M5.5 17.5 A 8 8 0 1 1 18.5 17.5" stroke="rgba(255,255,255,0.45)" stroke-width="2.4" stroke-linecap="round"/><path d="M5.5 17.5 A 8 8 0 1 1 19.6 12" stroke="#34D399" stroke-width="2.4" stroke-linecap="round"/><circle cx="12" cy="12" r="2.2" fill="#F8FAFC"/></svg>`,
  gauge: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m12 14 4-4"/><path d="M3.34 19a10 10 0 1 1 17.32 0"/></svg>`,
  sparkles: `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor" aria-hidden="true"><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2z"/></svg>`,
  cpu: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4"/></svg>`,
  activity: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M22 12h-4l-3 9L9 3l-3 9H2"/></svg>`,
  layers: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polygon points="12 2 2 7 12 12 22 7 12 2"/><polyline points="2 17 12 22 22 17"/><polyline points="2 12 12 17 22 12"/></svg>`,
  boxes: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/></svg>`,
  barChart: `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>`,
  clock: `<svg viewBox="0 0 24 24" width="11" height="11" fill="none" stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg>`,
  coins: `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M18.09 10.37A6 6 0 1 1 10.34 18"/><path d="M7 6h1v4"/></svg>`,
  refresh: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/></svg>`,
  check: `<svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"/></svg>`,
  alert: `<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>`,
} as const;

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatLocalResetTime(resetTimeIso: string | null): string {
  if (!resetTimeIso) return '';
  const d = new Date(resetTimeIso);
  if (Number.isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay =
    d.getFullYear() === now.getFullYear() &&
    d.getMonth() === now.getMonth() &&
    d.getDate() === now.getDate();

  const timeStr = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (sameDay) return timeStr;
  const dateStr = d.toLocaleDateString([], { month: 'short', day: 'numeric' });
  return `${dateStr} ${timeStr}`;
}

function worstStatusOfCategory(cat: CategoryQuotaSummary): { label: string; cls: string } {
  const rank: Record<QuotaStatus, number> = {
    exhausted: 4,
    low: 3,
    moderate: 2,
    healthy: 1,
    unknown: 0,
  };
  const worst =
    rank[cat.fiveHour.status] >= rank[cat.weekly.status]
      ? cat.fiveHour.status
      : cat.weekly.status;

  switch (worst) {
    case 'healthy':
      return { label: '充裕', cls: 'badge-ok' };
    case 'moderate':
      return { label: '正常', cls: 'badge-warn' };
    case 'low':
      return { label: '偏低', cls: 'badge-low' };
    case 'exhausted':
      return { label: '已耗尽', cls: 'badge-danger' };
    default:
      return { label: '待同步', cls: 'badge-neutral' };
  }
}

function renderBlockBar(percent: number, status: QuotaStatus, slim = false): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const scaled = (clamped / 100) * BLOCK_COUNT;
  const fullBlocks = Math.floor(scaled);
  const remainderPct = Math.round((scaled - fullBlocks) * 100);

  const cells: string[] = [];
  for (let i = 0; i < BLOCK_COUNT; i++) {
    let w = 0;
    if (i < fullBlocks) w = 100;
    else if (i === fullBlocks && remainderPct >= 8) w = remainderPct;
    cells.push(
      w > 0
        ? `<div class="block-cell"><div class="block-fill fill-${status}" style="width:${w}%"></div></div>`
        : `<div class="block-cell"></div>`
    );
  }
  return `<div class="block-bar${slim ? ' slim' : ''}" role="progressbar" aria-valuenow="${clamped.toFixed(1)}" aria-valuemin="0" aria-valuemax="100">${cells.join('')}</div>`;
}

function renderWindowRow(tag: string, label: string, win: QuotaWindow): string {
  if (!win.available || win.remainingPercent === null) {
    return `
      <div class="window-row window-unavailable">
        <div class="window-head">
          <span class="window-title-group">
            <span class="window-tag">${escapeHtml(tag)}</span>
            <span class="window-label">${escapeHtml(label)}</span>
          </span>
          <span class="window-note">${escapeHtml(win.note || '暂无数据')}</span>
        </div>
        ${renderBlockBar(0, 'unknown', true)}
      </div>
    `;
  }

  const pct = `${win.remainingPercent.toFixed(1)}%`;
  const resetIso = win.resetTime ? escapeHtml(win.resetTime) : '';
  const localTime = formatLocalResetTime(win.resetTime);
  const cdText = formatCountdown(win.resetTime, { includeSecondsWithHours: true });
  const footLeft = win.resetTime
    ? `<span class="window-foot-left">${ICONS.clock}<span>重置 <span class="countdown" data-reset-iso="${resetIso}">${escapeHtml(cdText)}</span></span></span>`
    : `<span class="window-foot-left">${win.remainingPercent >= 99.9 ? `${ICONS.check}<span>满额可用</span>` : '—'}</span>`;

  return `
    <div class="window-row">
      <div class="window-head">
        <span class="window-title-group">
          <span class="window-tag">${escapeHtml(tag)}</span>
          <span class="window-label">${escapeHtml(label)}</span>
        </span>
        <span class="window-pct status-${win.status}">${pct}</span>
      </div>
      ${renderBlockBar(win.remainingPercent, win.status)}
      <div class="window-foot">
        ${footLeft}
        <span>${localTime ? `于 ${escapeHtml(localTime)}` : ''}${win.note ? ` · ${escapeHtml(win.note)}` : ''}</span>
      </div>
    </div>
  `;
}

function renderCategoryCard(cat: CategoryQuotaSummary): string {
  const iconSvg = cat.id === 'gemini' ? ICONS.sparkles : ICONS.cpu;
  const badge = worstStatusOfCategory(cat);

  return `
    <div class="category-card ${escapeHtml(cat.id)}">
      <div class="category-header">
        <div class="card-header-left">
          <span class="cat-icon ${escapeHtml(cat.id)}">${iconSvg}</span>
          <div class="category-name">${escapeHtml(cat.name)}</div>
        </div>
        <span class="badge ${badge.cls}">${badge.label}</span>
      </div>
      <div class="window-list">
        ${renderWindowRow('5H', '5 Hours', cat.fiveHour)}
        ${renderWindowRow('WK', 'Weekly', cat.weekly)}
      </div>
    </div>
  `;
}

function renderCurrentConversationCard(conv: CurrentConversationMetrics | null): string {
  if (!conv) {
    return `
      <div class="panel-card">
        <div class="card-header">
          <div class="card-header-left">
            <span class="card-icon accent">${ICONS.activity}</span>
            <div class="card-title">当前对话消耗</div>
          </div>
        </div>
        <div class="empty-note">暂未检测到活跃对话记录</div>
      </div>
    `;
  }

  const speedAvg =
    conv.avgTokensPerSec !== null ? `${conv.avgTokensPerSec.toFixed(1)}` : '—';
  const speedSub =
    conv.latestTokensPerSec !== null
      ? `最新 ${conv.latestTokensPerSec.toFixed(1)} tok/s`
      : 'tok/s';

  const statusBadge =
    conv.status === 'running'
      ? `<span class="badge badge-accent"><span class="status-dot running"></span>运行中</span>`
      : `<span class="badge badge-neutral">空闲</span>`;

  const totalMix = Math.max(1, conv.inputTokens + conv.cacheReadTokens + conv.outputTokens);
  const inPct = (conv.inputTokens / totalMix) * 100;
  const cachePct = (conv.cacheReadTokens / totalMix) * 100;
  const outPct = (conv.outputTokens / totalMix) * 100;

  return `
    <div class="panel-card">
      <div class="card-header">
        <div class="card-header-left">
          <span class="card-icon accent">${ICONS.activity}</span>
          <div class="card-title">当前对话消耗</div>
        </div>
        ${statusBadge}
      </div>
      <div class="conv-meta-row">
        <div class="conv-title-line" title="${escapeHtml(conv.title)}">${escapeHtml(conv.title)}</div>
        <span class="model-chip">${escapeHtml(conv.modelDisplayName)}</span>
      </div>
      <div class="kpi-row-3">
        <div class="kpi-box">
          <span class="kpi-label">会话 Token</span>
          <span class="kpi-value">${formatCompactTokens(conv.totalTokens)}</span>
          <span class="kpi-sub">${conv.turns} 轮调用</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">预估费用</span>
          <span class="kpi-value">${formatUsd(conv.estimatedCostUsd)}</span>
          <span class="kpi-sub">API 折算</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">回复速度</span>
          <span class="kpi-value">${speedAvg}</span>
          <span class="kpi-sub">${escapeHtml(speedSub)}</span>
        </div>
      </div>
      <div class="token-mix-wrap">
        <div class="token-mix-bar" aria-label="Token composition">
          ${inPct > 0.4 ? `<div class="mix-seg-input" style="width:${inPct.toFixed(2)}%"></div>` : ''}
          ${cachePct > 0.4 ? `<div class="mix-seg-cache" style="width:${cachePct.toFixed(2)}%"></div>` : ''}
          ${outPct > 0.4 ? `<div class="mix-seg-output" style="width:${outPct.toFixed(2)}%"></div>` : ''}
        </div>
        <div class="meta-kv-list">
          <span class="kv-item"><span class="kv-dot mix-seg-input"></span>输入 <strong>${formatCompactTokens(conv.inputTokens)}</strong></span>
          <span class="kv-item"><span class="kv-dot mix-seg-cache"></span>缓存 <strong>${formatCompactTokens(conv.cacheReadTokens)}</strong>${conv.cacheHitRate !== null ? ` (${conv.cacheHitRate.toFixed(0)}%)` : ''}</span>
          <span class="kv-item"><span class="kv-dot mix-seg-output"></span>输出 <strong>${formatCompactTokens(conv.outputTokens)}</strong></span>
        </div>
      </div>
    </div>
  `;
}

function renderContextCard(conv: CurrentConversationMetrics | null): string {
  if (!conv) {
    return `
      <div class="panel-card">
        <div class="card-header">
          <div class="card-header-left">
            <span class="card-icon purple">${ICONS.layers}</span>
            <div class="card-title">上下文窗口</div>
          </div>
        </div>
        <div class="empty-note">暂无上下文窗口数据</div>
      </div>
    `;
  }

  const ctx = conv.context;
  const compactBadge = ctx.compacted
    ? `<span class="badge badge-purple">已自动压缩 ×${ctx.compactionCount}</span>`
    : `<span class="badge badge-ok">未压缩</span>`;

  const compactDetail = ctx.compacted
    ? `最近一次压缩：${ctx.lastCompactedAt ? escapeHtml(formatRelativeAge(ctx.lastCompactedAt)) : '本会话内'}`
    : '当前上下文尚未触发自动压缩';

  return `
    <div class="panel-card">
      <div class="card-header">
        <div class="card-header-left">
          <span class="card-icon purple">${ICONS.layers}</span>
          <div class="card-title">上下文窗口</div>
        </div>
        ${compactBadge}
      </div>
      <div class="window-row">
        <div class="window-head">
          <span class="window-label">窗口占用比例</span>
          <span class="window-pct status-${ctx.status}">${ctx.usagePercent.toFixed(1)}%</span>
        </div>
        ${renderBlockBar(ctx.usagePercent, ctx.status)}
        <div class="window-foot">
          <span>已用 <strong>${formatCompactTokens(ctx.usedTokens)}</strong> / ${formatCompactTokens(ctx.windowLimitTokens)}</span>
          <span>剩余 ${(100 - ctx.usagePercent).toFixed(1)}%</span>
        </div>
      </div>
      <div class="meta-kv-list">
        <span>${compactDetail}</span>
      </div>
    </div>
  `;
}

function renderSubtasksCard(subtasks: SubtasksSummary): string {
  const itemsHtml =
    subtasks.items.length > 0
      ? `
        <div class="subtask-list">
          ${subtasks.items
            .slice(0, 4)
            .map(
              (item) => `
              <div class="subtask-item">
                <div class="subtask-left">
                  <span class="status-dot ${escapeHtml(item.status)}"></span>
                  <span class="window-tag">${escapeHtml(item.agentName)}</span>
                  <span class="subtask-name" title="${escapeHtml(item.title)}">${escapeHtml(item.title)}</span>
                </div>
                <span class="kpi-sub">${item.stepCount} 步</span>
              </div>
            `
            )
            .join('')}
        </div>
      `
      : `<div class="empty-note">当前对话暂无后台子任务${subtasks.globalRunningCount > 0 ? `（其他对话有 ${subtasks.globalRunningCount} 个运行中）` : ''}</div>`;

  return `
    <div class="panel-card">
      <div class="card-header">
        <div class="card-header-left">
          <span class="card-icon ok">${ICONS.boxes}</span>
          <div class="card-title">后台子任务</div>
        </div>
        <span class="badge badge-neutral">共 ${subtasks.totalCount} 个</span>
      </div>
      <div class="kpi-row-2">
        <div class="kpi-box">
          <span class="kpi-label">运行中</span>
          <span class="kpi-value ${subtasks.runningCount > 0 ? 'status-healthy' : ''}">${subtasks.runningCount}</span>
          <span class="kpi-sub">全局在跑 ${subtasks.globalRunningCount}</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">已完成</span>
          <span class="kpi-value">${subtasks.completedCount}</span>
          <span class="kpi-sub">${subtasks.killedCount > 0 ? `已终止 ${subtasks.killedCount}` : `全局完成 ${subtasks.globalCompletedCount}`}</span>
        </div>
      </div>
      ${itemsHtml}
    </div>
  `;
}

function renderPersonalUsageSection(stats: PersonalUsageStats): string {
  const firstDay = stats.last30Days.daily[0]?.date ?? '';
  const lastDay = stats.last30Days.daily[stats.last30Days.daily.length - 1]?.date ?? '';
  const defaultHeatText = `${stats.last30Days.totalTurns.toLocaleString()} 次模型响应`;

  const heatmapCells = stats.last30Days.daily
    .map((d) => {
      const tip = `${d.date} · ${formatCompactTokens(d.totalTokens)} tok · ${formatUsd(d.estimatedCostUsd)} · ${d.turns} 轮`;
      return `<div class="heat-cell heat-${d.level}" data-heat-tip="${escapeHtml(tip)}" title="${escapeHtml(tip)}"></div>`;
    })
    .join('');

  const maxConvCost = stats.topConversations.reduce(
    (max, c) => (c.estimatedCostUsd > max ? c.estimatedCostUsd : max),
    0
  );

  const modelsHtml =
    stats.topModels.length > 0
      ? stats.topModels
          .map(
            (m, idx) => `
            <div class="rank-row">
              <div class="rank-row-top">
                <div class="rank-title-wrap">
                  <span class="rank-idx rank-${idx + 1}">#${idx + 1}</span>
                  <span class="rank-name" title="${escapeHtml(m.displayName)}">${escapeHtml(m.displayName)}</span>
                </div>
                <span class="rank-metric-pill ${escapeHtml(m.category)}">${m.sharePercent.toFixed(1)}%</span>
              </div>
              <div class="mini-share-track">
                <div class="mini-share-fill ${escapeHtml(m.category)}" style="width:${Math.max(2, Math.min(100, m.sharePercent))}%"></div>
              </div>
              <div class="rank-row-sub">
                <span class="rank-meta-group">
                  <span class="rank-meta-chip">${formatCompactTokens(m.totalTokens)} tok</span>
                  <span class="rank-meta-chip">${m.turns} 轮</span>
                </span>
                <span class="rank-cost-text">${formatUsd(m.estimatedCostUsd)}</span>
              </div>
            </div>
          `
          )
          .join('')
      : `<div class="empty-note">暂无模型使用统计</div>`;

  const topConvsHtml =
    stats.topConversations.length > 0
      ? stats.topConversations
          .map((c, idx) => {
            const relWidth =
              maxConvCost > 0
                ? Math.max(4, Math.min(100, (c.estimatedCostUsd / maxConvCost) * 100))
                : 0;
            return `
            <div class="rank-row rank-row-conv">
              <div class="rank-row-top rank-row-top-align">
                <div class="rank-title-wrap rank-title-wrap-top">
                  <span class="rank-idx rank-${idx + 1}">#${idx + 1}</span>
                  <span class="rank-name rank-name-clamp" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</span>
                </div>
                <span class="rank-metric-pill cost">${formatUsd(c.estimatedCostUsd)}</span>
              </div>
              <div class="mini-share-track">
                <div class="mini-share-fill conv-rank-${idx + 1}" style="width:${relWidth.toFixed(1)}%"></div>
              </div>
              <div class="rank-row-sub">
                <span class="rank-meta-group">
                  <span class="rank-model-tag" title="${escapeHtml(c.modelDisplayName)}">${escapeHtml(c.modelDisplayName)}</span>
                  <span class="rank-meta-chip">${formatCompactTokens(c.totalTokens)} tok</span>
                  <span class="rank-meta-chip">${c.turns} 轮</span>
                  ${c.compactionCount > 0 ? `<span class="rank-meta-chip compact">压缩 ×${c.compactionCount}</span>` : ''}
                </span>
              </div>
            </div>
          `;
          })
          .join('')
      : `<div class="empty-note">暂无对话消耗排行</div>`;

  return `
    <div class="section-head">
      <div class="section-title"><span class="section-icon">${ICONS.barChart}</span><span>个人用量统计</span></div>
      <div class="section-sub">本机实时聚合</div>
    </div>
    <div class="panel-card">
      <div class="stats-top-grid">
        <div class="kpi-box">
          <span class="kpi-label">今日消耗</span>
          <span class="kpi-value">${formatCompactTokens(stats.today.totalTokens)}</span>
          <span class="kpi-sub">预估 ${formatUsd(stats.today.estimatedCostUsd)} · ${stats.today.conversations} 对话</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">近 30 天活跃</span>
          <span class="kpi-value">${stats.last30Days.activeDays} / 30 天</span>
          <span class="kpi-sub">连续活跃 ${stats.last30Days.currentStreakDays} 天</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">近 30 天总计</span>
          <span class="kpi-value">${formatCompactTokens(stats.last30Days.totalTokens)}</span>
          <span class="kpi-sub">预估 ${formatUsd(stats.last30Days.estimatedCostUsd)} · ${stats.last30Days.totalConversations} 对话</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">最常用模型</span>
          <span class="kpi-value kpi-value-text">${escapeHtml(stats.mostUsedModel?.displayName ?? '—')}</span>
          <span class="kpi-sub">${stats.mostUsedModel ? `占比 ${stats.mostUsedModel.sharePercent.toFixed(1)}% · ${stats.mostUsedModel.turns} 轮` : '暂无数据'}</span>
        </div>
      </div>

      <div class="heatmap-wrap">
        <div class="heatmap-head">
          <span>近 30 天活跃热力图</span>
          <span class="heatmap-hover-info" id="heat-hover-info" data-default-text="${escapeHtml(defaultHeatText)}">${escapeHtml(defaultHeatText)}</span>
        </div>
        <div class="heatmap-grid">${heatmapCells}</div>
        <div class="heatmap-foot">
          <span>${escapeHtml(firstDay)}</span>
          <span class="heat-legend">
            <span>少</span>
            <span class="heat-legend-box heat-0"></span>
            <span class="heat-legend-box heat-1"></span>
            <span class="heat-legend-box heat-2"></span>
            <span class="heat-legend-box heat-3"></span>
            <span class="heat-legend-box heat-4"></span>
            <span>多</span>
          </span>
          <span>${escapeHtml(lastDay)}</span>
        </div>
      </div>

      <div class="stats-split">
        <div class="stats-col">
          <div class="sub-heading-row">
            <span class="sub-heading">${ICONS.cpu}<span>常用模型分布</span></span>
            <span class="sub-heading-hint">按 Token 占比</span>
          </div>
          <div class="rank-list">${modelsHtml}</div>
        </div>
        <div class="stats-col">
          <div class="sub-heading-row">
            <span class="sub-heading">${ICONS.coins}<span>最花额度的对话 Top 5</span></span>
            <span class="sub-heading-hint">按预估费用</span>
          </div>
          <div class="rank-list">${topConvsHtml}</div>
        </div>
      </div>
    </div>
  `;
}

function formatSubtitleText(snap: QuotaSnapshot | null): string {
  if (!snap) return 'Gemini · Claude & GPT';
  const quotaAge = formatRelativeAge(snap.fetchedAt);
  const telAge = snap.telemetry?.generatedAt ? formatRelativeAge(snap.telemetry.generatedAt) : '';
  const verb = snap.source === 'snapshot' ? '额度同步于' : '额度更新于';
  if (telAge && telAge !== quotaAge) {
    return `${verb} ${quotaAge} · 用量更新于 ${telAge}`;
  }
  return `${verb} ${quotaAge}`;
}

function computeSnapshotSignature(snap: QuotaSnapshot): string {
  const tel = snap.telemetry;
  return JSON.stringify([
    snap.fetchedAt,
    snap.source,
    snap.error ?? '',
    snap.plan.availablePromptCredits,
    snap.plan.availableFlowCredits,
    snap.categories.map((c) => [c.fiveHour.remainingPercent, c.weekly.remainingPercent]),
    tel?.currentConversation?.totalTokens,
    tel?.currentConversation?.turns,
    tel?.currentConversation?.status,
    tel?.currentConversation?.context.usedTokens,
    tel?.currentConversation?.context.compactionCount,
    tel?.subtasks.runningCount,
    tel?.subtasks.globalRunningCount,
    tel?.subtasks.completedCount,
    tel?.usageStats.today.totalTokens,
    tel?.usageStats.last30Days.totalTokens,
  ]);
}

function render(): void {
  const snap = state.snapshot;
  const tierName = snap?.plan.tierName || snap?.plan.planName || '';
  const subtitleText = formatSubtitleText(snap);

  const creditsHtml =
    snap && (snap.plan.availablePromptCredits !== null || snap.plan.availableFlowCredits !== null)
      ? `
        <div class="credits-strip">
          ${
            snap.plan.availablePromptCredits !== null
              ? `<span class="credit-chip"><span class="credit-label">${ICONS.coins}<span>Prompt Credits</span></span><strong>${snap.plan.availablePromptCredits.toLocaleString()}</strong></span>`
              : ''
          }
          ${
            snap.plan.availableFlowCredits !== null
              ? `<span class="credit-chip"><span class="credit-label">${ICONS.coins}<span>Flow Credits</span></span><strong>${snap.plan.availableFlowCredits.toLocaleString()}</strong></span>`
              : ''
          }
        </div>
      `
      : '';

  const errorBanner =
    state.error || snap?.error
      ? `
        <div class="error-banner" role="alert">
          <div class="error-left">
            ${ICONS.alert}
            <div><strong>加载失败：</strong> ${escapeHtml(state.error || snap?.error || '')}</div>
          </div>
          <div class="header-actions">
            ${
              state.canSendMessage
                ? `<button class="btn btn-primary" data-action="sync-live">同步最新</button>`
                : ''
            }
            <button class="btn" data-action="refresh">重试</button>
          </div>
        </div>
      `
      : '';

  let bodyHtml = '';
  if (!snap && !state.error) {
    bodyHtml = `
      <div class="loading-state">
        <div class="spinner"></div>
        <span>正在读取配额与用量数据…</span>
      </div>
    `;
  } else if (snap && !snap.error) {
    const tel = snap.telemetry;
    const showQuota = state.activeTab === 'all' || state.activeTab === 'quota';
    const showSession = state.activeTab === 'all' || state.activeTab === 'session';
    const showStats = state.activeTab === 'all' || state.activeTab === 'stats';

    const quotaSectionHtml = showQuota
      ? `
        <div class="section-head">
          <div class="section-title"><span class="section-icon">${ICONS.gauge}</span><span>额度与用量</span></div>
          <div class="section-sub">每格 5%（共 20 格）</div>
        </div>
        <div class="categories-grid">
          ${snap.categories.map(renderCategoryCard).join('')}
        </div>
        ${creditsHtml}
      `
      : '';

    const sessionSectionHtml =
      tel && showSession
        ? `
          <div class="section-head">
            <div class="section-title"><span class="section-icon">${ICONS.activity}</span><span>当前会话与任务洞察</span></div>
          </div>
          <div class="insights-grid">
            ${renderCurrentConversationCard(tel.currentConversation)}
            ${renderContextCard(tel.currentConversation)}
            ${renderSubtasksCard(tel.subtasks)}
          </div>
        `
        : '';

    const statsSectionHtml = tel && showStats ? renderPersonalUsageSection(tel.usageStats) : '';

    bodyHtml = `${quotaSectionHtml}${sessionSectionHtml}${statsSectionHtml}`;
  }

  const runningCount = snap?.telemetry?.subtasks?.globalRunningCount ?? 0;
  const runningBadge = runningCount > 0 ? `<span class="tab-badge">${runningCount}</span>` : '';

  const paneTabsHtml =
    snap && !snap.error
      ? `
        <div class="pane-tabs" role="tablist" aria-label="View sections">
          <button class="pane-tab ${state.activeTab === 'all' ? 'active' : ''}" data-pane-tab="all" role="tab" aria-selected="${state.activeTab === 'all'}">全部</button>
          <button class="pane-tab ${state.activeTab === 'quota' ? 'active' : ''}" data-pane-tab="quota" role="tab" aria-selected="${state.activeTab === 'quota'}">额度</button>
          <button class="pane-tab ${state.activeTab === 'session' ? 'active' : ''}" data-pane-tab="session" role="tab" aria-selected="${state.activeTab === 'session'}">对话${runningBadge}</button>
          <button class="pane-tab ${state.activeTab === 'stats' ? 'active' : ''}" data-pane-tab="stats" role="tab" aria-selected="${state.activeTab === 'stats'}">统计</button>
        </div>
      `
      : '';

  const prevScrollY = window.scrollY;
  root.innerHTML = `
    <div class="sticky-top">
      <div class="header">
        <div class="header-left">
          <span class="brand-icon">${ICONS.brand}</span>
          <div class="header-title-wrap">
            <div class="header-title-row">
              <h1 class="header-title">Models Remaining</h1>
              ${tierName ? `<span class="tier-pill">${escapeHtml(tierName)}</span>` : ''}
            </div>
            <div class="header-subtitle">
              <span class="live-dot" aria-hidden="true"></span>
              <span id="updated-age">${escapeHtml(subtitleText)}</span>
            </div>
          </div>
        </div>
        <div class="header-actions">
          <select class="select-compact" data-action="auto-refresh" aria-label="自动刷新间隔">
            <option value="15" ${state.autoRefreshSec === 15 ? 'selected' : ''}>15s 刷新</option>
            <option value="30" ${state.autoRefreshSec === 30 ? 'selected' : ''}>30s 刷新</option>
            <option value="60" ${state.autoRefreshSec === 60 ? 'selected' : ''}>60s 刷新</option>
            <option value="0" ${state.autoRefreshSec === 0 ? 'selected' : ''}>手动刷新</option>
          </select>
          ${
            snap?.source === 'snapshot' && state.canSendMessage
              ? `<button class="btn btn-primary" data-action="sync-live">同步实时</button>`
              : ''
          }
          <button class="btn" data-action="refresh" ${state.isRefreshing ? 'disabled' : ''}>
            <span class="${state.isRefreshing ? 'spin-inline' : ''}">${state.justRefreshed ? ICONS.check : ICONS.refresh}</span>
            <span>${state.isRefreshing ? '刷新中' : state.justRefreshed ? '已更新' : '刷新'}</span>
          </button>
        </div>
      </div>
      ${paneTabsHtml}
    </div>
    ${errorBanner}
    ${bodyHtml}
  `;

  if (prevScrollY > 0) {
    window.scrollTo(0, prevScrollY);
  }
}

async function triggerLiveSync(): Promise<void> {
  if (!state.canSendMessage) return;
  try {
    await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text: '/models-remaining' }],
    });
  } catch {
    // Ignore when surface disallows chat messages
  }
}

function setupDelegatedEvents(): void {
  root.addEventListener('click', (event) => {
    const target = event.target as HTMLElement | null;
    if (!target) return;

    const tabBtn = target.closest<HTMLButtonElement>('[data-pane-tab]');
    if (tabBtn) {
      const next = tabBtn.dataset.paneTab as ActiveTab;
      if (next && next !== state.activeTab) {
        state.activeTab = next;
        window.scrollTo(0, 0);
        render();
      }
      return;
    }

    const actionEl = target.closest<HTMLElement>('[data-action]');
    if (!actionEl) return;
    const action = actionEl.dataset.action;
    if (action === 'refresh') {
      void refreshFromServer(false);
    } else if (action === 'sync-live') {
      void triggerLiveSync();
    }
  });

  root.addEventListener('change', (event) => {
    const target = event.target as HTMLSelectElement | null;
    if (target?.dataset.action === 'auto-refresh') {
      setAutoRefresh(Number(target.value) || 0);
    }
  });

  root.addEventListener('pointerover', (event) => {
    const cell = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-heat-tip]');
    if (!cell) return;
    const infoEl = document.getElementById('heat-hover-info');
    if (infoEl) {
      infoEl.textContent = cell.dataset.heatTip || infoEl.dataset.defaultText || '';
    }
  });

  root.addEventListener('pointerout', (event) => {
    const cell = (event.target as HTMLElement | null)?.closest<HTMLElement>('[data-heat-tip]');
    if (!cell) return;
    const next = (event.relatedTarget as HTMLElement | null)?.closest<HTMLElement>('[data-heat-tip]');
    if (next) return;
    const infoEl = document.getElementById('heat-hover-info');
    if (infoEl) {
      infoEl.textContent = infoEl.dataset.defaultText || '';
    }
  });
}

function setAutoRefresh(seconds: number): void {
  state.autoRefreshSec = seconds;
  if (autoRefreshTimer !== null) {
    window.clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  if (seconds > 0) {
    autoRefreshTimer = window.setInterval(() => {
      if (!document.hidden && !state.isRefreshing) {
        void refreshFromServer(true);
      }
    }, seconds * 1000);
  }
}

function startLiveTick(): void {
  if (countdownTimer !== null) return;
  countdownTimer = window.setInterval(() => {
    if (document.hidden) return;
    const now = Date.now();
    document.querySelectorAll<HTMLElement>('[data-reset-iso]').forEach((el) => {
      const iso = el.dataset.resetIso || null;
      if (iso) {
        el.textContent = formatCountdown(iso, { nowMs: now, includeSecondsWithHours: true });
      }
    });
    const ageEl = document.getElementById('updated-age');
    if (ageEl && state.snapshot) {
      ageEl.textContent = formatSubtitleText(state.snapshot);
    }
  }, 1000);
}

function applySnapshot(data: unknown, silent = false): void {
  if (!data || typeof data !== 'object') return;
  const snap = data as QuotaSnapshot;
  const sig = computeSnapshotSignature(snap);
  const unchanged = silent && initialDataReceived && sig === lastRenderedSignature;

  initialDataReceived = true;
  state.snapshot = snap;
  state.error = snap.error ?? null;
  lastRenderedSignature = sig;

  if (unchanged) {
    const ageEl = document.getElementById('updated-age');
    if (ageEl) ageEl.textContent = formatSubtitleText(snap);
    return;
  }
  render();
}

async function refreshFromServer(silent = false): Promise<void> {
  if (state.isRefreshing) return;
  state.isRefreshing = true;
  if (!silent) {
    state.justRefreshed = false;
    state.error = null;
    render();
  }
  try {
    const res = await app.callServerTool({
      name: 'refresh_models_remaining',
      arguments: {},
    });
    if (res.structuredContent) {
      applySnapshot(res.structuredContent, silent);
      if (!silent) {
        state.justRefreshed = true;
        render();
        window.setTimeout(() => {
          if (state.justRefreshed) {
            state.justRefreshed = false;
            render();
          }
        }, 1500);
      }
    } else if (res.isError && !silent) {
      const msg =
        res.content?.find((c) => c.type === 'text')?.text ?? 'Unknown error refreshing quota';
      state.error = msg;
    }
  } catch (err) {
    if (!silent) {
      state.error = err instanceof Error ? err.message : String(err);
    }
  } finally {
    state.isRefreshing = false;
    if (!silent) render();
  }
}

function syncHostTheme(): void {
  const ctx = app.getHostContext();
  if (ctx?.theme) {
    applyDocumentTheme(ctx.theme);
  }
  if (ctx?.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

app.ontoolinput = () => {
  if (!state.snapshot) render();
};

app.ontoolresult = (result) => {
  if (result.structuredContent) {
    applySnapshot(result.structuredContent, false);
  } else if (result.isError) {
    const textItem = result.content?.find((c) => c.type === 'text');
    state.error = textItem && 'text' in textItem ? textItem.text : 'Tool returned an error';
    render();
  }
};

app.ontoolcancelled = () => {
  state.isRefreshing = false;
  render();
};

app.onhostcontextchanged = (ctx) => {
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
};

async function bootstrap(): Promise<void> {
  setupDelegatedEvents();
  startLiveTick();
  setAutoRefresh(state.autoRefreshSec);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && initialDataReceived && !state.isRefreshing) {
      void refreshFromServer(true);
    }
  });
  window.addEventListener('pagehide', () => {
    if (countdownTimer !== null) window.clearInterval(countdownTimer);
    if (autoRefreshTimer !== null) window.clearInterval(autoRefreshTimer);
  });
  try {
    await app.connect();
    syncHostTheme();
    state.canSendMessage = Boolean(app.getHostCapabilities()?.message);
    render();

    window.setTimeout(() => {
      if (!initialDataReceived && !state.isRefreshing) {
        void refreshFromServer(false);
      }
    }, 350);
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    render();
  }
}

void bootstrap();
