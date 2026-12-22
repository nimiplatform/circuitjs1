import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { packHostedWeb } from '@nimiplatform/app-tools/web/release';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const outDir = path.join(repoRoot, 'dist-web');

const archiveEnv = process.env.NIMI_WEB_ARCHIVE?.trim() || '';
const archivePath = archiveEnv ? path.resolve(repoRoot, archiveEnv) : '';

const requireFromRoot = createRequire(path.join(repoRoot, 'package.json'));

function resolvePackageBin(pkgName, binName) {
  const pkgJsonPath = requireFromRoot.resolve(`${pkgName}/package.json`);
  const pkgJson = JSON.parse(readFileSync(pkgJsonPath, 'utf8'));
  const rel =
    typeof pkgJson.bin === 'string' ? pkgJson.bin : pkgJson.bin?.[binName];
  if (!rel) {
    throw new Error(
      `Unable to resolve "${binName}" CLI entry from ${pkgName}/package.json.`,
    );
  }
  return path.resolve(path.dirname(pkgJsonPath), rel);
}

function findHtmlFilesUnder(dir, relPrefix = '') {
  const found = [];
  if (!existsSync(dir)) return found;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const fullPath = path.join(dir, entry.name);
    const relPath = relPrefix ? `${relPrefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      found.push(...findHtmlFilesUnder(fullPath, relPath));
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.html')) {
      found.push(relPath);
    }
  }
  return found;
}

const tscEntry = resolvePackageBin('typescript', 'tsc');
const viteEntry = resolvePackageBin('vite', 'vite');

const tscResult = spawnSync(process.execPath, [tscEntry, '-p', 'tsconfig.json'], {
  cwd: repoRoot,
  env: process.env,
  stdio: 'inherit',
});

if (tscResult.error) {
  throw tscResult.error;
}
if (tscResult.status !== 0) {
  process.exit(tscResult.status ?? 1);
}

// Defer archive packing until after Vite completes, hygiene cleanup runs, and all runtime assets are verified.
const buildEnv = {
  ...process.env,
  NODE_ENV: 'production',
  NIMI_APP_CARRIER: 'web',
};
delete buildEnv.NIMI_WEB_ARCHIVE;

const buildResult = spawnSync(
  process.execPath,
  [viteEntry, 'build', '--config', 'vite.config.ts', '--mode', 'web-release'],
  {
    cwd: repoRoot,
    env: buildEnv,
    stdio: 'inherit',
  },
);

if (buildResult.error) {
  throw buildResult.error;
}
if (buildResult.status !== 0) {
  process.exit(buildResult.status ?? 1);
}

// Defense-in-depth cleanup for files incompatible with Hosted Web hosting.
for (const excludedPath of ['404.html', 'service-worker.js', 'sw.js', '__nimi']) {
  const fullPath = path.join(outDir, excludedPath);
  if (existsSync(fullPath)) {
    rmSync(fullPath, { recursive: true, force: true });
  }
}

const indexHtmlPath = path.join(outDir, 'index.html');
const manifestPath = path.join(outDir, 'nimi-web-bundle.json');
if (!existsSync(indexHtmlPath)) {
  throw new Error(`Hosted Web release build missing index.html in ${outDir}`);
}
if (!existsSync(manifestPath)) {
  throw new Error(
    `Hosted Web release build missing nimi-web-bundle.json in ${outDir}`,
  );
}

const bundleManifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
const bundleVersion = bundleManifest.version;
if (typeof bundleVersion !== 'string' || !bundleVersion.trim()) {
  throw new Error('nimi-web-bundle.json is missing a valid version.');
}

const releaseDir = path.join(outDir, '_releases', bundleVersion);
const releaseAssetsDir = path.join(releaseDir, 'assets');

const requiredPaths = [
  `_releases/${bundleVersion}/app-icon.png`,
  `_releases/${bundleVersion}/assets`,
  `_releases/${bundleVersion}/assets/setuplist.txt`,
  `_releases/${bundleVersion}/assets/circuits/lrc.txt`,
  `_releases/${bundleVersion}/assets/locale/locale_en.txt`,
  `_releases/${bundleVersion}/assets/images/hborder.png`,
  `_releases/${bundleVersion}/assets/font/fontello.css`,
  'circuitjs/font/webfontlicense.html',
  'circuitjs/about.html',
  'iframe.html',
];

for (const rel of requiredPaths) {
  if (!existsSync(path.join(outDir, rel))) {
    throw new Error(
      `Hosted Web release build missing required runtime asset "${rel}" in ${outDir}`,
    );
  }
}

const assetFiles = readdirSync(releaseAssetsDir);
if (!assetFiles.some((name) => /^index-[^/]+\.js$/u.test(name))) {
  throw new Error(
    `Hosted Web release build missing main entry bundle in ${releaseAssetsDir}`,
  );
}
if (!assetFiles.some((name) => /^circuitjs-[^/]+\.js$/u.test(name))) {
  throw new Error(
    `Hosted Web release build missing CircuitJS1 simulator bundle in ${releaseAssetsDir}`,
  );
}

const circuitFiles = readdirSync(path.join(releaseAssetsDir, 'circuits')).filter((name) =>
  name.endsWith('.txt'),
);
if (circuitFiles.length === 0) {
  throw new Error(
    `Hosted Web release build missing built-in circuit files in ${path.join(releaseAssetsDir, 'circuits')}`,
  );
}

const forbiddenReleaseHtml = findHtmlFilesUnder(path.join(outDir, '_releases'), '_releases');
if (forbiddenReleaseHtml.length > 0) {
  throw new Error(
    `Hosted Web release build must not contain HTML files under _releases/: ${forbiddenReleaseHtml.join(', ')}`,
  );
}

if (archivePath) {
  mkdirSync(path.dirname(archivePath), { recursive: true });
  await packHostedWeb(outDir, archivePath, { root: repoRoot });
}
