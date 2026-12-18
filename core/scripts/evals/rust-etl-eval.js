const path = require('node:path');
const { spawnSync } = require('node:child_process');

const repoRoot = path.resolve(__dirname, '../../..');
const rustDir = path.join(repoRoot, 'rust-etl-sidecar');
const builderImage = 'rust-etl-builder-check:latest';
const cargoArgs = ['test', '--test', 'complex_etl_integration'];

function runOrExit(cmd, args, cwd) {
  const result = spawnSync(cmd, args, { cwd, stdio: 'inherit' });
  if (result.error) {
    throw result.error;
  }
  if (typeof result.status === 'number' && result.status !== 0) {
    process.exit(result.status);
  }
}

const hasCargo = spawnSync('cargo', ['--version'], { stdio: 'ignore' });
if (hasCargo.status === 0) {
  runOrExit('cargo', cargoArgs, rustDir);
  process.exit(0);
}

const hasBuilderImage = spawnSync('docker', ['image', 'inspect', builderImage], {
  stdio: 'ignore',
});
if (hasBuilderImage.status !== 0) {
  runOrExit(
    'docker',
    ['build', '--target', 'builder', '-t', builderImage, 'rust-etl-sidecar'],
    repoRoot,
  );
}

runOrExit(
  'docker',
  [
    'run',
    '--rm',
    '-v',
    `${repoRoot}:/workspace`,
    '-v',
    'agent-rust-cargo-cache:/usr/local/cargo/registry',
    '-v',
    'agent-rust-target-cache:/workspace/rust-etl-sidecar/target',
    '-w',
    '/workspace/rust-etl-sidecar',
    builderImage,
    'cargo',
    ...cargoArgs,
  ],
  repoRoot,
);
