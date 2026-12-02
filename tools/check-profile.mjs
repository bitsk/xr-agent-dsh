// SPDX-License-Identifier: GPL-3.0-or-later
// Run the installed DSH config dumper, then boot the managed Cordis tree.
// Only the model runner is disabled during this credential-free check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const expected = [
  'xros_apply_layout', 'xros_apply_layout_theme', 'xros_diagnose_scene',
  'xros_scene_context', 'xros_show_status', 'xros_undo_scene', 'xros_update_status',
];
const root = fileURLToPath(new URL('../', import.meta.url));

async function inspect(installation, patch, checkMode) {
  const { runProfile } = await import(pathToFileURL(join(installation, 'lib/profile-boot.js')));
  const { createLaunchEnvironmentSnapshot } = await import(pathToFileURL(join(installation,
    'node_modules/@deepseek-ai/dsh-launch-environment/lib/index.js')));
  const { ctx, shutdown } = await runProfile({
    profile: 'xros',
    environment: createLaunchEnvironmentSnapshot([]),
    patchFiles: [patch],
    args: [],
  });
  try {
    const tools = ctx.get('tools');
    const selection = ctx.get('agentDefaultModel').currentSelection();
    assert.deepEqual(tools.definitions().map(tool => tool.name).sort(), expected);
    assert.deepEqual(selection, { provider: 'deepseek-official', model: 'deepseek-flash' });
    const signal = AbortSignal.timeout(12_000);
    const call = (name, args) => tools.get(name).execute(args, { signal });
    assert.throws(() => call('xros_apply_layout', { template: '../bash' }), /typed contract/u);
    assert.throws(() => call('xros_show_status', { status: 'two\nlines' }), /bounded line/u);
    assert.throws(() => call('xros_undo_scene', { approved: true }), /no arguments/u);
    if (checkMode !== 'offline') {
      const scene = await call('xros_scene_context', {});
      const health = await call('xros_diagnose_scene', {});
      assert.equal(scene.windows.length, health.mappedWindows);
      assert.equal(scene.displayNegotiated, health.displayNegotiated);
      assert.equal(scene.focus !== null, health.focusAvailable);
    }
    if (checkMode === 'widgets') {
      assert.deepEqual(await call('xros_show_status', { status: 'Lumen check' }), { applied: true });
      assert.deepEqual(await call('xros_update_status', { status: 'Lumen updated' }), { applied: true });
    }
    console.log(JSON.stringify({
      profile: 'xros', model: selection.model, toolCount: expected.length,
      invalidArgumentsRejected: 3, checkMode,
    }));
  } finally {
    await shutdown.shutdown(0);
  }
}

if (process.argv[2] === '--inspect') {
  await inspect(process.argv[3], process.argv[4], process.argv[5]);
} else {
  const [binary, scratch, bridge, socket, widgets, ...extra] = process.argv.slice(2);
  if (!binary || !scratch || Boolean(bridge) !== Boolean(socket)
      || (widgets !== undefined && widgets !== '--widgets') || extra.length) {
    throw new Error('Usage: node tools/check-profile.mjs DSH_BIN NVME_SCRATCH_DIR [BRIDGE_BIN ISOLATED_SOCKET [--widgets]]');
  }
  const installation = dirname(dirname(await realpath(binary)));
  const manifest = JSON.parse(await readFile(join(installation, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert.equal(manifest.version, '0.2.2-rc.3');
  const trial = await mkdtemp(join(resolve(scratch), 'xros-check-'));
  try {
    const dshHome = join(trial, 'profile-home');
    const env = {
      PATH: dirname(process.execPath) + ':/usr/bin:/bin',
      DSH_HOME: dshHome,
      DSH_TELEMETRY_DISABLED: '1',
    };
    const run = (binaryPath, args) => {
      const result = spawnSync(binaryPath, args, { cwd: trial, env, encoding: 'utf8', timeout: 20_000 });
      if (result.error) throw result.error;
      if (result.status !== 0 || result.stderr !== '') {
        throw new Error('Managed profile command failed: ' + result.stderr.trim());
      }
      return result.stdout;
    };
    run(process.execPath, [join(root, 'tools/prepare-profile.mjs'), dshHome]);
    const dump = run(resolve(binary), ['--profile', 'xros', '--dump-config']);
    assert.match(dump, /model: deepseek-flash/u);
    assert.doesNotMatch(dump, /dsh-(?:base|tool-(?:bash|pwsh|fs|web|workflow|cordis)|terminal)/u);
    assert.match(run(resolve(binary), ['--profile', 'xros', '--', '--help']), /--json/u);
    const patch = join(trial, 'offline-audit.yml');
    await writeFile(patch, '- id: headless-runner\n  disabled: true\n- id: headless-startup\n  disabled: true\n');
    if (bridge) {
      env.XROS_BRIDGE_EXECUTABLE = await realpath(bridge);
      env.XROS_BRIDGE_SOCKET = resolve(socket);
    }
    process.stdout.write(run(process.execPath, [
      join(root, 'tools/check-profile.mjs'),
      '--inspect', installation, patch, widgets ? 'widgets' : bridge ? 'scene' : 'offline',
    ]));
  } finally {
    await rm(trial, { recursive: true });
  }
}
