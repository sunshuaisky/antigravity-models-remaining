import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  RESOURCE_MIME_TYPE,
  RESOURCE_URI_META_KEY,
} from '@modelcontextprotocol/ext-apps/server';
import { getQuotaSnapshot } from './quota-client.js';
import { formatQuotaMarkdown } from './formatter.js';
import type { QuotaSnapshot } from '../shared/types.js';

const APP_URI = 'ui://models-remaining/dashboard.html';
const __dirname = path.dirname(fileURLToPath(import.meta.url));

let cachedHtml: { path: string; mtimeMs: number; content: string } | null = null;

function resolveAppHtmlPath(): string {
  return process.env.MODELS_REMAINING_APP_HTML?.trim() || path.resolve(__dirname, 'app.html');
}

async function readAppHtml(): Promise<string> {
  const htmlPath = resolveAppHtmlPath();
  const st = await fs.stat(htmlPath);
  if (cachedHtml && cachedHtml.path === htmlPath && cachedHtml.mtimeMs === st.mtimeMs) {
    return cachedHtml.content;
  }
  const content = await fs.readFile(htmlPath, 'utf8');
  cachedHtml = { path: htmlPath, mtimeMs: st.mtimeMs, content };
  return content;
}

function createErrorSnapshot(message: string): QuotaSnapshot {
  return {
    fetchedAt: new Date().toISOString(),
    plan: {
      tierName: null,
      planName: null,
      availablePromptCredits: null,
      availableFlowCredits: null,
    },
    categories: [],
    stats: { lowestRemainingPercent: null },
    error: message,
  };
}

const server = new McpServer({
  name: 'models-remaining-quota',
  version: '1.1.0',
});

server.registerResource(
  'Models Limit Remaining Dashboard',
  APP_URI,
  {
    description:
      'Interactive dashboard showing Gemini and Claude & GPT 5-hour and weekly quota remaining.',
    mimeType: RESOURCE_MIME_TYPE,
    _meta: { ui: { prefersBorder: false } },
  },
  async () => {
    const html = await readAppHtml();
    return {
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: html,
          _meta: { ui: { prefersBorder: false } },
        },
      ],
    };
  }
);

server.registerTool(
  'get_models_remaining',
  {
    title: 'Models Limit Remaining',
    description:
      'Fetch Antigravity 5-hour and weekly quota remaining for Gemini and Claude & GPT categories.',
    inputSchema: {},
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: {
      [RESOURCE_URI_META_KEY]: APP_URI,
      ui: { resourceUri: APP_URI },
      'com.google.antigravity/ui': {
        entrypoints: [
          { type: 'aux_pane', title: 'Models Remaining' },
          { type: 'global', title: 'Models Remaining' },
        ],
      },
    },
  },
  async () => {
    try {
      const snapshot = await getQuotaSnapshot();
      return {
        content: [{ type: 'text', text: formatQuotaMarkdown(snapshot) }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: 'text', text: `Error fetching models remaining: ${message}` }],
        structuredContent: createErrorSnapshot(message) as unknown as Record<string, unknown>,
      };
    }
  }
);

server.registerTool(
  'refresh_models_remaining',
  {
    title: 'Refresh Models Remaining',
    description: 'Internal app-only tool to refresh model quota snapshot without involving the model.',
    inputSchema: {},
    annotations: {
      readOnlyHint: true,
      idempotentHint: true,
      openWorldHint: false,
    },
    _meta: { ui: { visibility: ['app'] } },
  },
  async () => {
    try {
      const snapshot = await getQuotaSnapshot();
      return {
        content: [{ type: 'text', text: 'OK' }],
        structuredContent: snapshot as unknown as Record<string, unknown>,
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      return {
        isError: true,
        content: [{ type: 'text', text: message }],
        structuredContent: createErrorSnapshot(message) as unknown as Record<string, unknown>,
      };
    }
  }
);

server.connect(new StdioServerTransport()).catch((err) => {
  console.error('[models-remaining] fatal error:', err);
  process.exit(1);
});
