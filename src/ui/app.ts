import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import type {
  CategoryQuotaSummary,
  QuotaSnapshot,
  QuotaStatus,
  QuotaWindow,
} from '../shared/types.js';

interface UiState {
  snapshot: QuotaSnapshot | null;
  isRefreshing: boolean;
  autoRefreshSec: number;
  error: string | null;
  canSendMessage: boolean;
}

const state: UiState = {
  snapshot: null,
  isRefreshing: false,
  autoRefreshSec: 0,
  error: null,
  canSendMessage: false,
};

let autoRefreshTimer: number | null = null;
let countdownTimer: number | null = null;
let initialDataReceived = false;

const root = document.getElementById('app')!;
const app = new App({ name: 'Models Limit Remaining', version: '1.1.0' }, {});

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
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
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(fetchedAtIso)) / 1000));
  if (diffSec < 5) return '刚刚';
  if (diffSec < 60) return `${diffSec}s 前`;
  const mins = Math.floor(diffSec / 60);
  return `${mins}m 前`;
}

function statusClass(status: QuotaStatus): string {
  return `status-${status}`;
}

function fillClass(status: QuotaStatus): string {
  return `fill-${status}`;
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
        <div class="progress-track slim">
          <div class="progress-fill fill-unknown" style="width: 0%"></div>
        </div>
      </div>
    `;
  }

  const pct = `${win.remainingPercent.toFixed(1)}%`;
  const width = Math.max(0, Math.min(100, win.remainingPercent));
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
      <div class="progress-track">
        <div class="progress-fill ${fillClass(win.status)}" style="width: ${width}%"></div>
      </div>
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
        <span class="cat-icon ${escapeHtml(cat.id)}" aria-hidden="true">${iconSvg}</span>
        <div class="category-name">${escapeHtml(cat.name)}</div>
      </div>
      <div class="window-list">
        ${renderWindowRow('5H', '5 Hours', cat.fiveHour)}
        ${renderWindowRow('WK', 'Weekly', cat.weekly)}
      </div>
    </div>
  `;
}

function render(): void {
  const snap = state.snapshot;
  const tierName = snap?.plan.tierName || snap?.plan.planName || '';
  const ageText = snap ? formatRelativeAge(snap.fetchedAt) : '';
  const syncVerb = snap?.source === 'snapshot' ? '同步于' : '更新于';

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
        <span>正在读取配额数据…</span>
      </div>
    `;
  } else if (snap && !snap.error) {
    bodyHtml = `
      <div class="categories-grid">
        ${snap.categories.map(renderCategoryCard).join('')}
      </div>
      ${creditsHtml}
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
            <h1 class="header-title">Models Limit Remaining</h1>
            ${tierName ? `<span class="tier-pill">${escapeHtml(tierName)}</span>` : ''}
          </div>
          <div class="header-subtitle">
            <span class="live-dot" aria-hidden="true"></span>
            <span id="updated-age">${ageText ? `${syncVerb} ${escapeHtml(ageText)}` : 'Gemini · Claude & GPT'}</span>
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
          <span class="${state.isRefreshing ? 'spin-inline' : ''}">↻</span>
          <span>${state.isRefreshing ? '刷新中…' : '刷新'}</span>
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
    if (ageEl && state.snapshot?.fetchedAt) {
      const verb = state.snapshot.source === 'snapshot' ? '同步于' : '更新于';
      ageEl.textContent = `${verb} ${formatRelativeAge(state.snapshot.fetchedAt)}`;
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
  state.error = null;
  render();
  try {
    const res = await app.callServerTool({
      name: 'refresh_models_remaining',
      arguments: {},
    });
    if (res.structuredContent) {
      applySnapshot(res.structuredContent);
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
