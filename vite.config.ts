import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig, type Plugin, type ResolvedConfig } from 'vite';
import type { CodeSplittingNameFunction } from 'rolldown';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const repoRoot = path.dirname(fileURLToPath(import.meta.url));
const tsRoot = path.resolve(repoRoot, 'ts');
const publicDir = path.resolve(tsRoot, 'public');

function emitDirectoryAssets(
  emitFile: (asset: { type: 'asset'; fileName: string; source: Uint8Array }) => void,
  sourceDir: string,
  targetPrefix: string,
  options?: { skipHtml?: boolean },
): void {
  const walk = (currentDir: string, relativePrefix: string) => {
    for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
      const fullPath = path.join(currentDir, entry.name);
      const relPosix = relativePrefix ? `${relativePrefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(fullPath, relPosix);
      } else if (entry.isFile()) {
        if (options?.skipHtml && entry.name.toLowerCase().endsWith('.html')) {
          continue;
        }
        emitFile({
          type: 'asset',
          fileName: `${targetPrefix}/${relPosix}`,
          source: fs.readFileSync(fullPath),
        });
      }
    }
  };
  walk(sourceDir, '');
}

/**
 * Emits CircuitJS1 runtime data assets (built-in circuits, locales, UI images,
 * setuplist.txt) alongside the compiled JS bundle so ModuleBase.ts finds them
 * in managed-web (dist/renderer), web (dist-web), and hosted web-release builds.
 * The license page, about.html, and iframe.html stay under circuitjs/ and root so no
 * HTML files are ever emitted under _releases/.
 */
function emitCircuitJsAssets(): Plugin {
  let resolvedConfig: ResolvedConfig;
  return {
    name: 'circuitjs-emit-assets',
    apply: 'build',
    configResolved(config) {
      resolvedConfig = config;
    },
    transformIndexHtml(html) {
      if (resolvedConfig.mode !== 'web-release') return html;
      return html.replace('href="circuitjs/font/fontello.css"', `href="/${resolvedConfig.build.assetsDir}/font/fontello.css"`);
    },
    generateBundle() {
      const assetsDir = (resolvedConfig.build.assetsDir || 'circuitjs')
        .replace(/\\/gu, '/')
        .replace(/^\/+|\/+$/gu, '');
      const emit = (asset: { type: 'asset'; fileName: string; source: Uint8Array }) => {
        this.emitFile(asset);
      };
      for (const name of ['circuits', 'locale', 'images']) {
        emitDirectoryAssets(emit, path.join(publicDir, name), `${assetsDir}/${name}`, {
          skipHtml: true,
        });
      }
      emit({
        type: 'asset',
        fileName: `${assetsDir}/setuplist.txt`,
        source: fs.readFileSync(path.join(publicDir, 'setuplist.txt')),
      });

      const fontDir = path.join(publicDir, 'circuitjs', 'font');
      emitDirectoryAssets(emit, fontDir, `${assetsDir}/font`, { skipHtml: true });
      // about.html links to the license relative to circuitjs/.
      emit({
        type: 'asset',
        fileName: 'circuitjs/font/webfontlicense.html',
        source: fs.readFileSync(path.join(fontDir, 'webfontlicense.html')),
      });
      emit({
        type: 'asset',
        fileName: 'circuitjs/about.html',
        source: fs.readFileSync(path.join(tsRoot, 'circuitjs', 'about.html')),
      });
      emit({
        type: 'asset',
        fileName: 'iframe.html',
        source: fs.readFileSync(path.join(tsRoot, 'iframe.html')),
      });
    },
  };
}

function startupChunk(): CodeSplittingNameFunction {
  const candidates = [
    path.join(tsRoot, 'main.ts'),
    path.join(tsRoot, 'main.ts').replace(/\\/gu, '/'),
  ];
  let startup: Set<string> | null = null;
  return (id, ctx) => {
    if (startup == null) {
      const found = new Set<string>();
      const mainId = candidates.find((candidate) => ctx.getModuleInfo(candidate) != null);
      if (mainId) {
        const visit = (m: string) => {
          if (found.has(m)) return;
          found.add(m);
          ctx.getModuleInfo(m)?.importedIds.forEach(visit);
        };
        visit(mainId);
        found.delete(mainId);
      }
      startup = found;
    }
    return startup.has(id) ? 'circuitjs' : null;
  };
}

export default defineConfig(({ mode }) => {
  const isWebRelease = mode === 'web-release';
  const isWebOut = mode === 'web' || isWebRelease || process.env.NIMI_APP_CARRIER === 'web';
  const outDir = path.resolve(repoRoot, isWebOut ? 'dist-web' : 'dist/renderer');
  const pluginEnv: Record<string, string> = {};
  if (isWebOut) {
    pluginEnv.NIMI_APP_CARRIER = 'web';
  }
  return {
    root: tsRoot,
    publicDir,
    // Both Nimi carriers serve static assets without the upstream PHP relay.
    define: { 'import.meta.env.CIRCUITJS_SHORT_RELAY': JSON.stringify('off') },
    base: isWebRelease ? '/' : './',
    cacheDir: path.resolve(repoRoot, '.vite'),
    plugins: [
      nimiAppVitePlugin({
        root: repoRoot,
        ...(isWebRelease ? { release: true } : {}),
        ...(Object.keys(pluginEnv).length > 0 ? { env: pluginEnv } : {}),
      }),
      emitCircuitJsAssets(),
    ],
    build: {
      outDir,
      emptyOutDir: true,
      ...(isWebRelease ? {} : { assetsDir: 'circuitjs' }),
      copyPublicDir: false,
      rolldownOptions: {
        input: {
          index: path.resolve(tsRoot, 'index.html'),
        },
        output: {
          codeSplitting: {
            groups: [{ name: startupChunk(), debugName: 'startup' }],
          },
          // CircuitElm.getClassName() relies on this.constructor.name at runtime.
          minify: {
            mangle: {
              keepNames: { class: true, function: true },
            },
          },
        },
      },
    },
  };
});
