import fs from 'node:fs/promises';
import {
  fetchLiveSnapshot,
  hasLiveLsCredentials,
  resolveSnapshotCachePath,
  saveSnapshotCache,
} from './quota-client.js';
import { formatQuotaMarkdown } from './formatter.js';

async function readStdinText(): Promise<string> {
  if (process.stdin.isTTY) return '';
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  return Buffer.concat(chunks).toString('utf8');
}

async function isCacheFresh(maxAgeMs: number): Promise<boolean> {
  try {
    const st = await fs.stat(resolveSnapshotCachePath());
    return Date.now() - st.mtimeMs < maxAgeMs;
  } catch {
    return false;
  }
}

function hookResponseForEvent(eventName: string | undefined): string {
  return eventName === 'Stop' ? '{"decision":"allow"}\n' : '{}\n';
}

async function runHookMode(): Promise<void> {
  let hookEventName: string | undefined;
  try {
    const rawStdin = await readStdinText();
    if (rawStdin.trim()) {
      hookEventName = (JSON.parse(rawStdin) as { hookEventName?: string }).hookEventName;
    }
  } catch {
    // Ignore malformed stdin
  }

  if (hasLiveLsCredentials() && !(await isCacheFresh(10_000))) {
    try {
      const snapshot = await fetchLiveSnapshot();
      await saveSnapshotCache(snapshot);
    } catch {
      // Never block agent lifecycle if LS is unavailable
    }
  }

  process.stdout.write(hookResponseForEvent(hookEventName));
}

async function runCliMode(): Promise<void> {
  const quiet = process.argv.includes('--quiet');
  const asJson = process.argv.includes('--json');

  const snapshot = await fetchLiveSnapshot();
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
(isHook ? runHookMode() : runCliMode()).catch((err) => {
  if (isHook) {
    process.stdout.write('{}\n');
    process.exit(0);
  }
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
