import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = path.dirname(path.dirname(fileURLToPath(import.meta.url)));

function runNode(scriptPath, args, env = process.env) {
  const result = spawnSync(process.execPath, [scriptPath, ...args], {
    cwd: repoRoot,
    env,
    stdio: 'inherit',
  });
  if (result.error) {
    throw result.error;
  }
  if (result.status !== 0) {
    process.exit(result.status ?? 1);
  }
}

runNode(path.join(repoRoot, 'node_modules/typescript/bin/tsc'), ['-p', 'tsconfig.json']);
runNode(
  path.join(repoRoot, 'node_modules/vite/bin/vite.js'),
  ['build', '--config', 'vite.config.ts'],
  { ...process.env, NIMI_APP_CARRIER: 'web' },
);
