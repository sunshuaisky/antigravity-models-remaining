import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');
const distDir = path.join(rootDir, 'dist');

async function build() {
  await fs.mkdir(distDir, { recursive: true });

  const [, , uiResult, rawCss, htmlTemplate] = await Promise.all([
    // 1. Bundle & minify standalone MCP server (dist/server.mjs)
    esbuild.build({
      entryPoints: [path.join(rootDir, 'src/server/index.ts')],
      outfile: path.join(distDir, 'server.mjs'),
      bundle: true,
      minify: true,
      treeShaking: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      external: ['node:sqlite'],
      sourcemap: false,
      banner: {
        js: 'import { createRequire as __createRequire } from "node:module"; const require = __createRequire(import.meta.url);',
      },
    }),

    // 2. Bundle & minify quota sync CLI & hook helper (dist/fetch-quota.mjs)
    esbuild.build({
      entryPoints: [path.join(rootDir, 'src/server/sync-cli.ts')],
      outfile: path.join(distDir, 'fetch-quota.mjs'),
      bundle: true,
      minify: true,
      treeShaking: true,
      platform: 'node',
      target: 'node20',
      format: 'esm',
      external: ['node:sqlite'],
      sourcemap: false,
    }),

    // 3. Bundle & minify MCP App UI JS into memory
    esbuild.build({
      entryPoints: [path.join(rootDir, 'src/ui/app.ts')],
      bundle: true,
      write: false,
      minify: true,
      treeShaking: true,
      platform: 'browser',
      target: 'es2022',
      format: 'esm',
    }),

    fs.readFile(path.join(rootDir, 'src/ui/styles.css'), 'utf8'),
    fs.readFile(path.join(rootDir, 'src/ui/index.html'), 'utf8'),
  ]);

  const { code: minifiedCss } = await esbuild.transform(rawCss, {
    loader: 'css',
    minify: true,
  });

  const safeJs = uiResult.outputFiles[0].text.replace(/<\/script>/gi, '<\\/script>');
  const finalHtml = htmlTemplate
    .replace('/* __INLINE_CSS__ */', () => minifiedCss.trim())
    .replace('/* __INLINE_JS__ */', () => safeJs);

  const outHtmlPath = path.join(distDir, 'app.html');
  await fs.writeFile(outHtmlPath, finalHtml, 'utf8');

  const [serverStat, cliStat, htmlStat] = await Promise.all([
    fs.stat(path.join(distDir, 'server.mjs')),
    fs.stat(path.join(distDir, 'fetch-quota.mjs')),
    fs.stat(outHtmlPath),
  ]);
  console.log(
    `Built dist/server.mjs (${(serverStat.size / 1024).toFixed(1)} KiB), dist/fetch-quota.mjs (${(cliStat.size / 1024).toFixed(1)} KiB), dist/app.html (${(htmlStat.size / 1024).toFixed(1)} KiB)`
  );
}

build().catch((err) => {
  console.error(err);
  process.exit(1);
});
