import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const pluginDirName = 'models-remaining';
const targetDir = path.join(os.homedir(), '.gemini', 'config', 'plugins', pluginDirName);

const BUNDLE_ENTRIES = [
  'plugin.json',
  'mcp_config.json',
  'hooks.json',
  'README.md',
  'assets',
  'skills',
];

const DIST_FILES = ['server.mjs', 'fetch-quota.mjs', 'app.html'];

async function uninstall() {
  await fs.rm(targetDir, { recursive: true, force: true });
  console.log(`Removed plugin directory: ${targetDir}`);
}

async function install() {
  // Ensure build artifacts exist
  const serverPath = path.join(rootDir, 'dist', 'server.mjs');
  const htmlPath = path.join(rootDir, 'dist', 'app.html');
  try {
    await fs.access(serverPath);
    await fs.access(htmlPath);
  } catch {
    console.error('Missing dist/ artifacts. Run `npm run build` first.');
    process.exit(1);
  }

  await fs.rm(targetDir, { recursive: true, force: true });
  await fs.mkdir(targetDir, { recursive: true });

  for (const entry of BUNDLE_ENTRIES) {
    const src = path.join(rootDir, entry);
    const dst = path.join(targetDir, entry);
    try {
      await fs.access(src);
      await fs.cp(src, dst, { recursive: true });
    } catch {
      // Optional entry absent
    }
  }

  await fs.mkdir(path.join(targetDir, 'dist'), { recursive: true });
  for (const file of DIST_FILES) {
    await fs.cp(path.join(rootDir, 'dist', file), path.join(targetDir, 'dist', file));
  }

  console.log(`Installed plugin "${pluginDirName}" to: ${targetDir}`);
}

const isUninstall = process.argv.includes('--uninstall');
(isUninstall ? uninstall() : install()).catch((err) => {
  console.error(err);
  process.exit(1);
});
