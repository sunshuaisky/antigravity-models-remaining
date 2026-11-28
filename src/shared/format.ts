export function roundTo(value: number, decimals: number): number {
  const factor = 10 ** decimals;
  return Math.round(value * factor) / factor;
}

export function formatCompactTokens(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(2)}M`;
  if (tokens >= 1_000) return `${(tokens / 1_000).toFixed(1)}K`;
  return `${tokens}`;
}

export function formatUsd(usd: number): string {
  if (usd > 0 && usd < 0.01) return `$${usd.toFixed(4)}`;
  return `$${usd.toFixed(2)}`;
}

export function formatCountdown(
  resetTimeIso: string | null,
  options: { nowMs?: number; includeSecondsWithHours?: boolean } = {}
): string {
  if (!resetTimeIso) return '—';
  const targetMs = Date.parse(resetTimeIso);
  if (Number.isNaN(targetMs)) return resetTimeIso;
  const nowMs = options.nowMs ?? Date.now();
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec === 0) return '即将重置';

  const days = Math.floor(diffSec / 86400);
  const hours = Math.floor((diffSec % 86400) / 3600);
  const mins = Math.floor((diffSec % 3600) / 60);
  const secs = diffSec % 60;

  if (days > 0) return `${days}d ${hours}h ${mins}m`;
  if (hours > 0) {
    return options.includeSecondsWithHours
      ? `${hours}h ${String(mins).padStart(2, '0')}m ${String(secs).padStart(2, '0')}s`
      : `${hours}h ${mins}m`;
  }
  if (mins > 0) {
    return options.includeSecondsWithHours
      ? `${mins}m ${String(secs).padStart(2, '0')}s`
      : `${mins}m ${secs}s`;
  }
  return `${secs}s`;
}

export function formatRelativeAge(iso: string | null, nowMs = Date.now()): string {
  if (!iso) return '';
  const parsed = Date.parse(iso);
  if (Number.isNaN(parsed)) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - parsed) / 1000));
  if (diffSec < 5) return '刚刚';
  if (diffSec < 60) return `${diffSec}s 前`;
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m 前`;
  const hours = Math.floor(mins / 60);
  return `${hours}h 前`;
}
