import type { QuotaSnapshot, QuotaWindow } from '../shared/types.js';

export function formatCountdown(resetTimeIso: string | null, nowMs = Date.now()): string {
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
  if (hours > 0) return `${hours}h ${mins}m`;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return `${tokens}`;
}

export function formatUsd(usd: number): string {
  if (usd < 0.01 && usd > 0) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

function statusEmoji(status: string): string {
  switch (status) {
    case 'healthy':
      return '🟢';
    case 'moderate':
      return '🟡';
    case 'low':
      return '🟠';
    case 'exhausted':
      return '🔴';
    default:
      return '⚪';
  }
}

function formatWindowCell(w: QuotaWindow): string {
  if (!w.available || w.remainingPercent === null) {
    return w.note || '未单独返回';
  }
  const cd = w.resetTime ? ` (${formatCountdown(w.resetTime)})` : '';
  return `${statusEmoji(w.status)} **${w.remainingPercent.toFixed(1)}%**${cd}`;
}

export function formatQuotaMarkdown(snapshot: QuotaSnapshot): string {
  const lines: string[] = [];

  const tierLabel = snapshot.plan.tierName || snapshot.plan.planName || 'Antigravity';
  lines.push(`# Models Limit Remaining (${tierLabel})`);

  const creditParts: string[] = [];
  if (snapshot.plan.availablePromptCredits !== null) {
    creditParts.push(`Prompt Credits: ${snapshot.plan.availablePromptCredits.toLocaleString()}`);
  }
  if (snapshot.plan.availableFlowCredits !== null) {
    creditParts.push(`Flow Credits: ${snapshot.plan.availableFlowCredits.toLocaleString()}`);
  }
  if (creditParts.length > 0) {
    lines.push(`**Credits:** ${creditParts.join(' · ')}`);
  }
  lines.push('');

  lines.push('| Category | 5 Hours | Weekly |');
  lines.push('| --- | --- | --- |');
  for (const cat of snapshot.categories) {
    lines.push(
      `| **${cat.name}** | ${formatWindowCell(cat.fiveHour)} | ${formatWindowCell(cat.weekly)} |`
    );
  }

  const tel = snapshot.telemetry;
  if (tel) {
    if (tel.currentConversation) {
      const c = tel.currentConversation;
      const speedText =
        c.avgTokensPerSec !== null ? `${c.avgTokensPerSec.toFixed(1)} tok/s` : '—';
      const compactText = c.context.compacted
        ? `已自动压缩 ×${c.context.compactionCount}`
        : '未压缩';
      lines.push('');
      lines.push(`### 📈 当前对话 · ${c.title}`);
      lines.push(
        `- **消耗**：${formatCompactTokens(c.totalTokens)} tokens（预估 ${formatUsd(c.estimatedCostUsd)} · 速度 ${speedText} · ${c.turns} 轮）`
      );
      lines.push(
        `- **🫧 上下文**：${c.context.usagePercent.toFixed(1)}%（${formatCompactTokens(c.context.usedTokens)} / ${formatCompactTokens(c.context.windowLimitTokens)}）· ${compactText}`
      );
      lines.push(
        `- **🧱 后台子任务**：运行中 ${tel.subtasks.runningCount} · 已完成 ${tel.subtasks.completedCount}`
      );
    }

    const u = tel.usageStats;
    lines.push('');
    lines.push('### 📊 个人用量统计');
    lines.push(
      `- **今日**：${formatCompactTokens(u.today.totalTokens)} tokens · 预估 ${formatUsd(u.today.estimatedCostUsd)} · ${u.today.conversations} 个对话`
    );
    lines.push(
      `- **近 30 天**：活跃 ${u.last30Days.activeDays} 天 · 共 ${formatCompactTokens(u.last30Days.totalTokens)} tokens（预估 ${formatUsd(u.last30Days.estimatedCostUsd)}）`
    );
    if (u.mostUsedModel) {
      lines.push(
        `- **最常用模型**：${u.mostUsedModel.displayName}（占比 ${u.mostUsedModel.sharePercent.toFixed(1)}%）`
      );
    }
  }

  lines.push('');
  lines.push(`_Fetched at ${snapshot.fetchedAt}_`);
  return lines.join('\n');
}
