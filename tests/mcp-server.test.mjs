import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const serverEntry = path.join(rootDir, 'dist', 'server.mjs');
const syncCliEntry = path.join(rootDir, 'dist', 'fetch-quota.mjs');

async function withMcpClient(envOverrides, fn) {
  const env = { ...process.env, ...envOverrides };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete env[k];
  }
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry],
    env,
  });
  const client = new Client({ name: 'models-remaining-test', version: '1.1.0' });
  await client.connect(transport);
  try {
    return await fn(client);
  } finally {
    await client.close();
  }
}

test('exposes MCP App tools, metadata entrypoints, and ui:// resource', async () => {
  await withMcpClient({}, async (client) => {
    const { tools } = await client.listTools();
    const mainTool = tools.find((t) => t.name === 'get_models_remaining');
    const refreshTool = tools.find((t) => t.name === 'refresh_models_remaining');

    assert.ok(mainTool, 'get_models_remaining tool should be registered');
    assert.ok(refreshTool, 'refresh_models_remaining tool should be registered');

    assert.equal(mainTool._meta?.ui?.resourceUri, 'ui://models-remaining/dashboard.html');
    assert.deepEqual(mainTool._meta?.['com.google.antigravity/ui']?.entrypoints, [
      { type: 'aux_pane', title: 'Models Remaining' },
      { type: 'global', title: 'Models Remaining' },
    ]);
    assert.deepEqual(refreshTool._meta?.ui?.visibility, ['app']);

    const read = await client.readResource({ uri: 'ui://models-remaining/dashboard.html' });
    assert.equal(read.contents.length, 1);
    assert.equal(read.contents[0].mimeType, 'text/html;profile=mcp-app');
    assert.ok(read.contents[0].text.includes('<!DOCTYPE html>'));
    assert.ok(read.contents[0].text.includes('block-bar'), 'UI should render 20-block segmented progress bars');
  });
});

test('live mode returns Gemini & Claude/GPT quotas plus local telemetry analytics', async () => {
  const tmpPluginData = await fs.mkdtemp(path.join(os.tmpdir(), 'models-remaining-live-'));
  try {
    await withMcpClient({ PLUGIN_DATA: tmpPluginData }, async (client) => {
      const res = await client.callTool({ name: 'get_models_remaining', arguments: {} });
      assert.notEqual(res.isError, true, `Unexpected error: ${JSON.stringify(res.content)}`);
      assert.equal(res.structuredContent.source, 'live');

      const cats = res.structuredContent.categories;
      assert.equal(cats.length, 2);
      assert.equal(cats[0].id, 'gemini');
      assert.equal(cats[0].name, 'Gemini');
      assert.equal(cats[1].id, 'claude-and-gpt');
      assert.equal(cats[1].name, 'Claude & GPT');

      assert.equal(cats[0].fiveHour.available, true);
      assert.equal(typeof cats[0].fiveHour.remainingPercent, 'number');
      assert.equal(cats[0].weekly.available, true);
      assert.equal(typeof cats[0].weekly.remainingPercent, 'number');
      assert.equal(cats[1].fiveHour.available, true);
      assert.equal(typeof cats[1].fiveHour.remainingPercent, 'number');
      assert.equal(cats[1].weekly.available, true);
      assert.equal(typeof cats[1].weekly.remainingPercent, 'number');

      const tel = res.structuredContent.telemetry;
      assert.ok(tel, 'telemetry snapshot should be included');
      assert.equal(typeof tel.subtasks.runningCount, 'number');
      assert.equal(typeof tel.subtasks.completedCount, 'number');
      assert.equal(tel.usageStats.last30Days.daily.length, 30);
      assert.equal(typeof tel.usageStats.today.totalTokens, 'number');
      assert.ok(Array.isArray(tel.usageStats.topModels));
      assert.ok(Array.isArray(tel.usageStats.topConversations));
      if (tel.currentConversation) {
        assert.equal(typeof tel.currentConversation.totalTokens, 'number');
        assert.equal(typeof tel.currentConversation.estimatedCostUsd, 'number');
        assert.equal(typeof tel.currentConversation.context.usagePercent, 'number');
        assert.equal(typeof tel.currentConversation.context.compacted, 'boolean');
      }

      const text = res.content.find((c) => c.type === 'text')?.text ?? '';
      assert.ok(text.includes('| **Gemini** |'));
      assert.ok(text.includes('| **Claude & GPT** |'));
      assert.ok(text.includes('| Category | 5 Hours | Weekly |'));
    });
  } finally {
    await fs.rm(tmpPluginData, { recursive: true, force: true });
  }
});

test('sandboxed MCP server without LS env serves sanitized v4 snapshot with fresh telemetry', async () => {
  const tmpPluginData = await fs.mkdtemp(path.join(os.tmpdir(), 'models-remaining-cache-'));
  try {
    const { stdout } = await execFileAsync(process.execPath, [syncCliEntry, '--quiet'], {
      env: { ...process.env, PLUGIN_DATA: tmpPluginData },
    });
    assert.ok(stdout.includes('Synced quota snapshot'));

    await execFileAsync(process.execPath, [syncCliEntry, '--telemetry-only', '--quiet'], {
      env: { ...process.env, PLUGIN_DATA: tmpPluginData },
    });

    const cachedRaw = await fs.readFile(path.join(tmpPluginData, 'latest-quota.json'), 'utf8');
    const cachedJson = JSON.parse(cachedRaw);
    assert.equal(cachedJson.version, 4);
    assert.ok(cachedJson.snapshot.telemetry, 'v4 cache should persist telemetry');

    // Verify --hook checks snapshot.fetchedAt rather than file mtime so --telemetry-only never starves live quota sync
    const stalePayload = {
      ...cachedJson,
      fetchedAt: '2020-01-01T00:00:00.000Z',
      snapshot: { ...cachedJson.snapshot, fetchedAt: '2020-01-01T00:00:00.000Z' },
    };
    await fs.writeFile(
      path.join(tmpPluginData, 'latest-quota.json'),
      JSON.stringify(stalePayload),
      'utf8'
    );
    const { stdout: hookOut } = await execFileAsync(
      'sh',
      ['-c', 'echo \'{"hookEventName":"Stop"}\' | "$1" "$2" --hook', '--', process.execPath, syncCliEntry],
      {
        env: { ...process.env, PLUGIN_DATA: tmpPluginData },
      }
    );
    assert.equal(hookOut.trim(), '{"decision":"allow"}');
    const afterHook = JSON.parse(
      await fs.readFile(path.join(tmpPluginData, 'latest-quota.json'), 'utf8')
    );
    assert.notEqual(
      afterHook.snapshot.fetchedAt,
      '2020-01-01T00:00:00.000Z',
      'hook should refresh stale quota even when file mtime is brand new'
    );
    assert.ok(!cachedRaw.includes('apiKey'));
    assert.ok(!cachedRaw.includes('email'));
    if (process.env.ANTIGRAVITY_CSRF_TOKEN) {
      assert.ok(!cachedRaw.includes(process.env.ANTIGRAVITY_CSRF_TOKEN));
    }

    await withMcpClient(
      {
        PLUGIN_DATA: tmpPluginData,
        ANTIGRAVITY_LS_ADDRESS: undefined,
        ANTIGRAVITY_CSRF_TOKEN: undefined,
      },
      async (client) => {
        const res = await client.callTool({ name: 'get_models_remaining', arguments: {} });
        assert.notEqual(res.isError, true, `Unexpected error: ${JSON.stringify(res.content)}`);
        assert.equal(res.structuredContent.source, 'snapshot');
        assert.equal(res.structuredContent.categories.length, 2);
        assert.equal(res.structuredContent.telemetry.usageStats.last30Days.daily.length, 30);

        const refreshed = await client.callTool({
          name: 'refresh_models_remaining',
          arguments: {},
        });
        assert.notEqual(refreshed.isError, true);
        assert.equal(refreshed.structuredContent.categories[0].name, 'Gemini');
        assert.equal(refreshed.structuredContent.categories[1].name, 'Claude & GPT');
      }
    );
  } finally {
    await fs.rm(tmpPluginData, { recursive: true, force: true });
  }
});
