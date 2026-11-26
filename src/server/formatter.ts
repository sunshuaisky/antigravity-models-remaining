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

  lines.push('');
  lines.push(`_Fetched at ${snapshot.fetchedAt}_`);
  return lines.join('\n');
}
