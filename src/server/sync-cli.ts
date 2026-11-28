import {
  fetchLiveSnapshot,
  hasLiveLsCredentials,
  readSnapshotCache,
  refreshLocalTelemetryInCache,
  resolveSnapshotCachePath,
  saveSnapshotCache,
} from './quota-client.js';
import { formatQuotaMarkdown } from './formatter.js';

async function readStdinText(timeoutMs = 400): Promise<string> {
  if (process.stdin.isTTY) return '';
  return new Promise<string>((resolve) => {
    const chunks: Buffer[] = [];
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      process.stdin.removeListener('data', onData);
      process.stdin.removeListener('end', finish);
      process.stdin.removeListener('error', finish);
      process.stdin.pause();
      resolve(Buffer.concat(chunks).toString('utf8'));
    };
    const onData = (chunk: Buffer | string) => {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    };
    const timer = setTimeout(finish, timeoutMs);
    process.stdin.on('data', onData);
    process.stdin.once('end', finish);
    process.stdin.once('error', finish);
    process.stdin.resume();
  });
}

function isTimestampFresh(iso: string | undefined | null, maxAgeMs: number): boolean {
  if (!iso) return false;
  const ms = Date.parse(iso);
  if (Number.isNaN(ms)) return false;
  return Date.now() - ms < maxAgeMs;
}

function hookResponseForEvent(eventName: string | undefined): string {
  return eventName === 'Stop' ? '{"decision":"allow"}\n' : '{}\n';
}

async function runHookMode(): Promise<void> {
  let hookEventName: string | undefined;
  let conversationId: string | undefined;
  try {
    const rawStdin = await readStdinText();
    if (rawStdin.trim()) {
      const parsed = JSON.parse(rawStdin) as {
        hookEventName?: string;
        conversationId?: string;
      };
      hookEventName = parsed.hookEventName;
      conversationId = parsed.conversationId;
    }
  } catch {
    // Ignore malformed stdin
  }

  try {
    const cached = await readSnapshotCache();
    // Use snapshot.fetchedAt (NOT file mtime!) so --telemetry-only refreshes never starve live quota syncs
    const quotaMaxAgeMs = hookEventName === 'PreInvocation' ? 30_000 : 8_000;
    const quotaFresh = isTimestampFresh(cached?.fetchedAt, quotaMaxAgeMs);
    const telemetryFresh = isTimestampFresh(cached?.telemetry?.generatedAt, 2_000);

    if (hasLiveLsCredentials() && !quotaFresh) {
      const snapshot = await fetchLiveSnapshot(undefined, {
        preferredConversationId: conversationId ?? null,
      });
      await saveSnapshotCache(snapshot);
    } else if (!telemetryFresh) {
      await refreshLocalTelemetryInCache(conversationId ?? null);
    }
  } catch {
    // Never block agent lifecycle if LS or local files are unavailable
  }

  process.stdout.write(hookResponseForEvent(hookEventName));
}

async function runTelemetryOnlyMode(): Promise<void> {
  const quiet = process.argv.includes('--quiet');
  const snapshot = await refreshLocalTelemetryInCache(
    process.env.ANTIGRAVITY_CONVERSATION_ID ?? null
  );
  if (!quiet && snapshot) {
    process.stdout.write(`Updated local telemetry at ${resolveSnapshotCachePath()}\n`);
  }
}

async function runCliMode(): Promise<void> {
  const quiet = process.argv.includes('--quiet');
  const asJson = process.argv.includes('--json');

  const snapshot = await fetchLiveSnapshot(undefined, {
    preferredConversationId: process.env.ANTIGRAVITY_CONVERSATION_ID ?? null,
  });
  const cachePath = await saveSnapshotCache(snapshot);

  if (quiet) {
    process.stdout.write(`Synced quota snapshot to ${cachePath}\n`);
    return;
  }

  process.stdout.write(
    asJson ? `${JSON.stringify(snapshot, null, 2)}\n` : `${formatQuotaMarkdown(snapshot)}\n`
  );
}

const isHook = process.argv.includes('--hook');
const isTelemetryOnly = process.argv.includes('--telemetry-only');

const runner = isHook ? runHookMode : isTelemetryOnly ? runTelemetryOnlyMode : runCliMode;
runner().catch((err) => {
  if (isHook) {
    process.stdout.write('{}\n');
    process.exit(0);
  }
  if (isTelemetryOnly) {
    process.exit(0);
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
