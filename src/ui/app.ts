import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  CategoryQuotaSummary,
  CurrentConversationMetrics,
  PersonalUsageStats,
  QuotaSnapshot,
  QuotaStatus,
  QuotaWindow,
  SubtasksSummary,
} from '../shared/types.js';

interface UiState {
  snapshot: QuotaSnapshot | null;
  isRefreshing: boolean;
  justRefreshed: boolean;
  autoRefreshSec: number;
  error: string | null;
  canSendMessage: boolean;
}

const state: UiState = {
  snapshot: null,
  isRefreshing: false,
  justRefreshed: false,
  autoRefreshSec: 0,
  error: null,
  canSendMessage: false,
};

const BLOCK_COUNT = 20;

let autoRefreshTimer: number | null = null;
let countdownTimer: number | null = null;
let initialDataReceived = false;

const root = document.getElementById('app')!;
const app = new App({ name: 'Models Limit Remaining', version: '1.2.0' }, {});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return `${tokens}`;
}

function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function formatCountdown(resetTimeIso: string | null, nowMs = Date.now()): string {
  if (!resetTimeIso) return '—';
  const targetMs = Date.parse(resetTimeIso);
  if (Number.isNaN(targetMs)) return resetTimeIso;
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec === 0) return '即将重置';

  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;

  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) return `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`;
  if (mins > 0) return `${mins}m ${String(secs).padStart(2, '0')}s`;
  return `${secs}s`;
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

function formatRelativeAge(fetchedAtIso: string | null): string {
  if (!fetchedAtIso) return '';
  const parsed = Date.parse(fetchedAtIso);
  if (Number.isNaN(parsed)) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - parsed) / 1000));
  if (diffSec < 5) return '刚刚';
  if (diffSec < 60) return `${diffSec}s 前`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m 前`;
  const hours = Math.floor(mins / 60);
  return `${hours}h 前`;
}

function statusClass(status: QuotaStatus): string {
  return `status-${status}`;
}

function fillClass(status: QuotaStatus): string {
  return `fill-${status}`;
}

/**
 * Renders a 20-segment rectangular block progress bar.
 */
function renderBlockBar(percent: number, status: QuotaStatus, slim = false): string {
  const clamped = Math.max(0, Math.min(100, percent));
  const scaled = (clamped / 100) * BLOCK_COUNT;
  const fullBlocks = Math.floor(scaled);
  const remainderPct = Math.round((scaled - fullBlocks) * 100);
  const fClass = fillClass(status);

  const cells: string[] = [];
  for (let i = 0; i < BLOCK_COUNT; i++) {
    let w = 0;
    if (i < fullBlocks) {
      w = 100;
    } else if (i === fullBlocks && remainderPct >= 8) {
      w = remainderPct;
    }
    cells.push(
      w > 0
        ? `<div class="block-cell"><div class="block-fill ${fClass}" style="width:${w}%"></div></div>`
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
  const footLeft = win.resetTime
    ? `<span>重置 <span class="countdown" data-reset-iso="${resetIso}">${escapeHtml(formatCountdown(win.resetTime))}</span></span>`
    : `<span>${win.remainingPercent >= 99.9 ? '✓ 满额可用' : '—'}</span>`;

  return `
    <div class="window-row">
      <div class="window-head">
        <span class="window-title-group">
          <span class="window-tag">${escapeHtml(tag)}</span>
          <span class="window-label">${escapeHtml(label)}</span>
        </span>
        <span class="window-pct ${statusClass(win.status)}">${pct}</span>
      </div>
      ${renderBlockBar(win.remainingPercent, win.status)}
      <div class="window-foot">
        ${footLeft}
        <span>${localTime ? `于 ${escapeHtml(localTime)} 重置` : ''}${win.note ? ` · ${escapeHtml(win.note)}` : ''}</span>
      </div>
    </div>
  `;
}

function renderCategoryCard(cat: CategoryQuotaSummary): string {
  const iconSvg =
    cat.id === 'gemini'
      ? `<svg viewBox="0 0 24 24" width="13" height="13" fill="currentColor"><path d="M12 2l2.4 7.6L22 12l-7.6 2.4L12 22l-2.4-7.6L2 12l7.6-2.4L12 2z"/></svg>`
      : `<svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><rect x="5" y="5" width="14" height="14" rx="3"/><path d="M9 1v4M15 1v4M9 19v4M15 19v4M1 9h4M1 15h4M19 9h4M19 15h4"/></svg>`;

  return `
    <div class="category-card">
      <div class="category-header">
        <div class="card-header-left">
          <span class="cat-icon ${escapeHtml(cat.id)}" aria-hidden="true">${iconSvg}</span>
          <div class="category-name">${escapeHtml(cat.name)}</div>
        </div>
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
          <div class="card-title">📈 当前对话消耗</div>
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

  return `
    <div class="panel-card">
      <div class="card-header">
        <div class="card-title">📈 当前对话消耗</div>
        ${statusBadge}
      </div>
      <div class="conv-title-line" title="${escapeHtml(conv.title)}">
        ${escapeHtml(conv.title)} · <strong>${escapeHtml(conv.modelDisplayName)}</strong>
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
          <span class="kpi-sub">按 API 折算</span>
        </div>
        <div class="kpi-box">
          <span class="kpi-label">回复速度</span>
          <span class="kpi-value">${speedAvg}</span>
          <span class="kpi-sub">${escapeHtml(speedSub)}</span>
        </div>
      </div>
      <div class="meta-kv-list">
        <span>输入 <strong>${formatCompactTokens(conv.inputTokens)}</strong></span>
        <span>缓存读取 <strong>${formatCompactTokens(conv.cacheReadTokens)}</strong>${conv.cacheHitRate !== null ? ` (${conv.cacheHitRate.toFixed(0)}%)` : ''}</span>
        <span>输出 <strong>${formatCompactTokens(conv.outputTokens)}</strong></span>
      </div>
    </div>
  `;
}

function renderContextCard(conv: CurrentConversationMetrics | null): string {
  if (!conv) {
    return `
      <div class="panel-card">
        <div class="card-header">
          <div class="card-title">🫧 上下文信息</div>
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
        <div class="card-title">🫧 上下文信息</div>
        ${compactBadge}
      </div>
      <div class="window-row">
        <div class="window-head">
          <span class="window-label">窗口占用比例</span>
          <span class="window-pct ${statusClass(ctx.status)}">${ctx.usagePercent.toFixed(1)}%</span>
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
        <div class="card-title">🧱 后台子任务</div>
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

  const heatmapCells = stats.last30Days.daily
    .map((d) => {
      const tip = `${d.date} · ${formatCompactTokens(d.totalTokens)} tokens · 预估 ${formatUsd(d.estimatedCostUsd)} · ${d.turns} 轮 / ${d.conversations} 对话`;
      return `<div class="heat-cell heat-${d.level}" data-heat-tip="${escapeHtml(tip)}" title="${escapeHtml(tip)}"></div>`;
    })
    .join('');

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
                <span class="rank-metric">${m.sharePercent.toFixed(1)}%</span>
              </div>
              <div class="mini-share-track">
                <div class="mini-share-fill ${escapeHtml(m.category)}" style="width:${Math.min(100, m.sharePercent)}%"></div>
              </div>
              <div class="rank-row-sub">
                <span>${formatCompactTokens(m.totalTokens)} tokens · ${m.turns} 轮</span>
                <span>预估 ${formatUsd(m.estimatedCostUsd)}</span>
              </div>
            </div>
          `
          )
          .join('')
      : `<div class="empty-note">暂无模型使用统计</div>`;

  const topConvsHtml =
    stats.topConversations.length > 0
      ? stats.topConversations
          .map(
            (c, idx) => `
            <div class="rank-row">
              <div class="rank-row-top">
                <div class="rank-title-wrap">
                  <span class="rank-idx rank-${idx + 1}">#${idx + 1}</span>
                  <span class="rank-name" title="${escapeHtml(c.title)}">${escapeHtml(c.title)}</span>
                </div>
                <span class="rank-metric">${formatUsd(c.estimatedCostUsd)}</span>
              </div>
              <div class="rank-row-sub">
                <span>${escapeHtml(c.modelDisplayName)} · ${formatCompactTokens(c.totalTokens)} tok</span>
                <span>${c.turns} 轮${c.compactionCount > 0 ? ` · 压缩×${c.compactionCount}` : ''}</span>
              </div>
            </div>
          `
          )
          .join('')
      : `<div class="empty-note">暂无对话消耗排行</div>`;

  return `
    <div class="section-head">
      <div class="section-title">📊 个人用量统计</div>
      <div class="section-sub">基于本机 Antigravity 对话日志实时统计</div>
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
          <span class="kpi-value" style="font-size:13px;">${escapeHtml(stats.mostUsedModel?.displayName ?? '—')}</span>
          <span class="kpi-sub">${stats.mostUsedModel ? `占比 ${stats.mostUsedModel.sharePercent.toFixed(1)}% · ${stats.mostUsedModel.turns} 轮` : '暂无数据'}</span>
        </div>
      </div>

      <div class="heatmap-wrap">
        <div class="heatmap-head">
          <span>近 30 天活跃情况</span>
          <span id="heat-hover-info">${stats.last30Days.totalTurns.toLocaleString()} 次模型响应</span>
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
          <span>${escapeHtml(lastDay)} (今天)</span>
        </div>
      </div>

      <div class="stats-split">
        <div>
          <div class="section-head" style="margin-bottom:7px;">
            <span class="section-title">常用模型分布</span>
          </div>
          <div class="rank-list">${modelsHtml}</div>
        </div>
        <div>
          <div class="section-head" style="margin-bottom:7px;">
            <span class="section-title">最花额度的对话 Top 5</span>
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
              ? `<span class="credit-chip">Prompt Credits: <strong>${snap.plan.availablePromptCredits.toLocaleString()}</strong></span>`
              : ''
          }
          ${
            snap.plan.availableFlowCredits !== null
              ? `<span class="credit-chip">Flow Credits: <strong>${snap.plan.availableFlowCredits.toLocaleString()}</strong></span>`
              : ''
          }
        </div>
      `
      : '';

  const errorBanner =
    state.error || snap?.error
      ? `
        <div class="error-banner">
          <div><strong>加载失败：</strong> ${escapeHtml(state.error || snap?.error || '')}</div>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            ${
              state.canSendMessage
                ? `<button class="btn btn-primary" id="btn-sync-live-err">同步最新</button>`
                : ''
            }
            <button class="btn" id="btn-retry">重试</button>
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
    const telemetryHtml = tel
      ? `
        <div class="section-head">
          <div class="section-title">当前会话与任务洞察</div>
        </div>
        <div class="insights-grid">
          ${renderCurrentConversationCard(tel.currentConversation)}
          ${renderContextCard(tel.currentConversation)}
          ${renderSubtasksCard(tel.subtasks)}
        </div>
        ${renderPersonalUsageSection(tel.usageStats)}
      `
      : '';

    bodyHtml = `
      <div class="section-head">
        <div class="section-title">🔝 额度与用量</div>
        <div class="section-sub">每格代表 5%（共 20 格）</div>
      </div>
      <div class="categories-grid">
        ${snap.categories.map(renderCategoryCard).join('')}
      </div>
      ${creditsHtml}
      ${telemetryHtml}
    `;
  }

  root.innerHTML = `
    <div class="header">
      <div class="header-left">
        <span class="brand-icon" aria-hidden="true">
          <svg viewBox="0 0 24 24" width="18" height="18" fill="none">
            <path d="M5.5 17.5 A 8 8 0 1 1 18.5 17.5" stroke="#475569" stroke-width="2.4" stroke-linecap="round"/>
            <path d="M5.5 17.5 A 8 8 0 1 1 19.6 12" stroke="#34D399" stroke-width="2.4" stroke-linecap="round"/>
            <circle cx="12" cy="12" r="2.2" fill="#F8FAFC"/>
          </svg>
        </span>
        <div class="header-title-wrap">
          <div class="header-title-row">
            <h1 class="header-title">Models Limit & Usage</h1>
            ${tierName ? `<span class="tier-pill">${escapeHtml(tierName)}</span>` : ''}
          </div>
          <div class="header-subtitle">
            <span class="live-dot" aria-hidden="true"></span>
            <span id="updated-age">${escapeHtml(subtitleText)}</span>
          </div>
        </div>
      </div>
      <div class="header-actions">
        <select class="select-compact" id="auto-refresh-select" aria-label="Auto refresh interval">
          <option value="0" ${state.autoRefreshSec === 0 ? 'selected' : ''}>自动刷新: 关</option>
          <option value="30" ${state.autoRefreshSec === 30 ? 'selected' : ''}>每 30s</option>
          <option value="60" ${state.autoRefreshSec === 60 ? 'selected' : ''}>每 60s</option>
        </select>
        ${
          snap?.source === 'snapshot' && state.canSendMessage
            ? `<button class="btn btn-primary" id="btn-sync-live">同步实时</button>`
            : ''
        }
        <button class="btn" id="btn-refresh" ${state.isRefreshing ? 'disabled' : ''}>
          <span class="${state.isRefreshing ? 'spin-inline' : ''}">${state.justRefreshed ? '✓' : '↻'}</span>
          <span>${state.isRefreshing ? '刷新中…' : state.justRefreshed ? '已刷新' : '刷新'}</span>
        </button>
      </div>
    </div>
    ${errorBanner}
    ${bodyHtml}
  `;

  bindEvents();
}

function bindEvents(): void {
  document.getElementById('btn-refresh')?.addEventListener('click', () => {
    void refreshFromServer();
  });

  document.getElementById('btn-retry')?.addEventListener('click', () => {
    void refreshFromServer();
  });

  const triggerLiveSync = async () => {
    if (!state.canSendMessage) return;
    try {
      await app.sendMessage({
        role: 'user',
        content: [{ type: 'text', text: '/models-remaining' }],
      });
    } catch {
      // Ignore
    }
  };
  document.getElementById('btn-sync-live')?.addEventListener('click', () => {
    void triggerLiveSync();
  });
  document.getElementById('btn-sync-live-err')?.addEventListener('click', () => {
    void triggerLiveSync();
  });

  const autoSelect = document.getElementById('auto-refresh-select') as HTMLSelectElement | null;
  autoSelect?.addEventListener('change', () => {
    const secs = Number(autoSelect.value) || 0;
    setAutoRefresh(secs);
  });

  const heatInfoEl = document.getElementById('heat-hover-info');
  if (heatInfoEl) {
    const defaultText = heatInfoEl.textContent ?? '';
    document.querySelectorAll<HTMLElement>('[data-heat-tip]').forEach((cell) => {
      cell.addEventListener('mouseenter', () => {
        heatInfoEl.textContent = cell.dataset.heatTip || defaultText;
      });
      cell.addEventListener('mouseleave', () => {
        heatInfoEl.textContent = defaultText;
      });
    });
  }
}

function setAutoRefresh(seconds: number): void {
  state.autoRefreshSec = seconds;
  if (autoRefreshTimer !== null) {
    window.clearInterval(autoRefreshTimer);
    autoRefreshTimer = null;
  }
  if (seconds > 0) {
    autoRefreshTimer = window.setInterval(() => {
      if (!state.isRefreshing) {
        void refreshFromServer();
      }
    }, seconds * 1000);
  }
}

function startLiveTick(): void {
  if (countdownTimer !== null) return;
  countdownTimer = window.setInterval(() => {
    const now = Date.now();
    document.querySelectorAll<HTMLElement>('[data-reset-iso]').forEach((el) => {
      const iso = el.dataset.resetIso || null;
      if (iso) {
        el.textContent = formatCountdown(iso, now);
      }
    });
    const ageEl = document.getElementById('updated-age');
    if (ageEl && state.snapshot) {
      ageEl.textContent = formatSubtitleText(state.snapshot);
    }
  }, 1000);
}

function applySnapshot(data: unknown): void {
  if (!data || typeof data !== 'object') return;
  const snap = data as QuotaSnapshot;
  initialDataReceived = true;
  state.snapshot = snap;
  state.error = snap.error ?? null;
  render();
}

async function refreshFromServer(): Promise<void> {
  if (state.isRefreshing) return;
  state.isRefreshing = true;
  state.justRefreshed = false;
  state.error = null;
  render();
  try {
    const res = await app.callServerTool({
      name: 'refresh_models_remaining',
      arguments: {},
    });
    if (res.structuredContent) {
      applySnapshot(res.structuredContent);
      state.justRefreshed = true;
      window.setTimeout(() => {
        if (state.justRefreshed) {
          state.justRefreshed = false;
          render();
        }
      }, 1500);
    } else if (res.isError) {
      const msg =
        res.content?.find((c) => c.type === 'text')?.text ?? 'Unknown error refreshing quota';
      state.error = msg;
    }
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
  } finally {
    state.isRefreshing = false;
    render();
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
    applySnapshot(result.structuredContent);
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
  startLiveTick();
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
        void refreshFromServer();
      }
    }, 350);
  } catch (err) {
    state.error = err instanceof Error ? err.message : String(err);
    render();
  }
}

void bootstrap();
