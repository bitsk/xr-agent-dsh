// SPDX-License-Identifier: GPL-3.0-or-later
// Run the installed DSH config dumper, then boot the managed Cordis tree.
// Only the model runner is disabled during this credential-free check.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const expected = [
  'get_goal',
  'create_goal',
  'update_goal',
  'xros_recovery_advice',
  'xros_synapse_status',
  'xros_open_android_app',
  'xros_synapse_schedule',
  'xros_synapse_request_gate',
  'xros_native_tools',
  'xros_companion_presence',
  'xros_show_controls',
  'xros_consume_events',
  'xros_synthesize_theme',
  'xros_set_theme',
  'xros_request_snapshot',
  'xros_save_capsule',
  'xros_switch_capsule',
  'xros_arrange_pointed',
  'xros_apply_layout',
  'xros_apply_layout_theme',
  'xros_diagnose_scene',
  'xros_scene_context',
  'xros_show_status',
  'xros_undo_scene',
  'xros_update_status',
];
const root = fileURLToPath(new URL('../', import.meta.url));

async function inspect(installation, patch, checkMode, provider, model) {
  const { runProfile } = await import(pathToFileURL(join(installation, 'lib/profile-boot.js')));
  const { createLaunchEnvironmentSnapshot } = await import(
    pathToFileURL(join(installation, 'node_modules/@deepseek-ai/dsh-launch-environment/lib/index.js'))
  );
  const { ctx, shutdown } = await runProfile({
    profile: 'xros',
    environment: createLaunchEnvironmentSnapshot([]),
    patchFiles: [patch],
    args: [],
  });
  try {
    const tools = ctx.get('tools');
    const selection = ctx.get('agentDefaultModel').currentSelection();
    assert.deepEqual(
      tools
        .definitions()
        .map((tool) => tool.name)
        .sort(),
      expected.toSorted(),
    );
    assert.deepEqual(selection, { provider, model });
    const signal = AbortSignal.timeout(12_000);
    const call = (name, args) => tools.get(name).execute(args, { signal });
    assert.throws(() => call('xros_apply_layout', { template: '../bash' }), /typed contract/u);
    assert.throws(() => call('xros_set_theme', { preset: 'made_up' }), /official/u);
    assert.throws(() => call('xros_show_status', { status: 'two\nlines' }), /bounded line/u);
    assert.throws(() => call('xros_undo_scene', { approved: true }), /no arguments/u);
    await assert.rejects(call('xros_request_snapshot', { window: 'w1', approved: true }), /one window/u);
    await assert.rejects(call('xros_request_snapshot', { window: 'unissued' }), /window/iu);
    await assert.rejects(call('xros_synapse_request_gate', { realm: 'phone', offer: 'fake', approved: true }), /contract/u);
    await assert.rejects(call('xros_synapse_schedule', { realm: 'public', state: 'active' }), /contract/u);
    await assert.rejects(call('xros_open_android_app', { app: '' }), /Invalid Android app/u);
    if (process.env.XROS_SYNAPSE_SOCKET) {
      const live = await call('xros_synapse_status', {});
      assert.equal(live.realms.length, 5);
      assert.deepEqual(await call('xros_synapse_request_gate', { realm: 'windows', offer: 'o' + '0'.repeat(48) }), { status: 'denied' });
    }
    if (checkMode !== 'offline') {
      const scene = await call('xros_scene_context', {});
      const health = await call('xros_diagnose_scene', {});
      assert.equal(scene.windows.length, health.mappedWindows);
      assert.equal(scene.displayNegotiated, health.displayNegotiated);
      assert.equal(scene.focus !== null, health.focusAvailable);
    }
    if (checkMode === 'widgets') {
      const bridge = ctx.get('xrosBridge');
      const scene = await bridge.scene(signal);
      assert.ok(scene.windows.length >= 2);
      const preset = scene.theme === 'aether.xingye' ? 'liuxia' : 'xingye';
      assert.deepEqual(await call('xros_set_theme', { preset }), { applied: true });
      const switched = await bridge.scene(signal);
      assert.equal(switched.theme, 'aether.' + preset);
      assert.deepEqual(switched.windows, scene.windows);
      assert.deepEqual(await call('xros_undo_scene', {}), { applied: true });
      assert.equal((await bridge.scene(signal)).theme, scene.theme);
      assert.deepEqual(await call('xros_arrange_pointed', { intent: 'compare' }),
        { applied: false, rejection: 'point_again' });
      assert.equal(scene.aim.length, 1);
      assert.deepEqual(await call('xros_arrange_pointed', { intent: 'read' }), { applied: true });
      assert.deepEqual(await call('xros_undo_scene', {}), { applied: true });
      for (const [slot, preset, window] of [
        ['reading', 'liuxia', scene.windows[0]],
        ['desk', 'xingye', scene.windows[1]],
      ]) {
        assert.deepEqual(
          await call('xros_save_capsule', {
            slot,
            preset,
            windows: [window],
            template: 'focus_reading',
            distance_m: 1.8,
            pitch_deg: 0,
          }),
          { applied: true },
        );
      }
      for (const [slot, theme] of [
        ['reading', 'aether.liuxia'],
        ['desk', 'aether.xingye'],
        ['reading', 'aether.liuxia'],
      ]) {
        assert.deepEqual(await call('xros_switch_capsule', { slot }), { applied: true });
        assert.equal((await bridge.scene(signal)).theme, theme);
      }
      const start = performance.now();
      assert.deepEqual(await call('xros_synthesize_theme', { hue: 225, altitude: 22 }), {
        applied: true,
      });
      const elapsed = performance.now() - start;
      assert.ok(elapsed < 100, 'Local procedural theme transaction took ' + elapsed + ' ms');
      assert.match((await bridge.scene(signal)).theme, /^aether[.]generated[.][0-9a-f]{16}$/u);
      console.log(JSON.stringify({ capsuleSwitches: 3, localThemeMs: elapsed }));
      assert.deepEqual(await call('xros_show_status', { status: 'Lumen check' }), { applied: true });
      assert.deepEqual(await call('xros_update_status', { status: 'Lumen updated' }), { applied: true });
    }
    console.log(
      JSON.stringify({
        profile: 'xros',
        provider, model,
        toolCount: expected.length,
        invalidArgumentsRejected: 8,
        checkMode,
      }),
    );
  } finally {
    await shutdown.shutdown(0);
  }
}

if (process.argv[2] === '--inspect') {
  await inspect(...process.argv.slice(3));
} else {
  const [binary, scratch, bridge, socket, widgets, ...extra] = process.argv.slice(2);
  if (
    !binary ||
    !scratch ||
    Boolean(bridge) !== Boolean(socket) ||
    (widgets !== undefined && widgets !== '--widgets') ||
    extra.length
  ) {
    throw new Error(
      'Usage: node tools/check-profile.mjs DSH_BIN NVME_SCRATCH_DIR [BRIDGE_BIN ISOLATED_SOCKET [--widgets]]',
    );
  }
  const installation = dirname(dirname(await realpath(binary)));
  const manifest = JSON.parse(await readFile(join(installation, 'package.json'), 'utf8'));
  assert.equal(manifest.name, '@deepseek-ai/dsh');
  assert.equal(spawnSync(binary, ['--version'], { encoding: 'utf8' }).stdout.trim(), manifest.version);
  const trial = await mkdtemp(join(resolve(scratch), 'xros-check-'));
  try {
    const dshHome = join(trial, 'profile-home');
    const env = {
      PATH: dirname(process.execPath) + ':/usr/bin:/bin',
      DSH_HOME: dshHome,
      DSH_TELEMETRY_DISABLED: '1',
    };
    if (process.env.XROS_SYNAPSE_SOCKET && process.env.XROS_SYNAPSE_EXECUTABLE) {
      env.XROS_SYNAPSE_SOCKET = resolve(process.env.XROS_SYNAPSE_SOCKET);
      env.XROS_SYNAPSE_EXECUTABLE = await realpath(process.env.XROS_SYNAPSE_EXECUTABLE);
    }
    const run = (binaryPath, args) => {
      const result = spawnSync(binaryPath, args, { cwd: trial, env, encoding: 'utf8', timeout: 20_000 });
      if (result.error) throw result.error;
      if (result.status !== 0 || result.stderr !== '') {
        throw new Error('Managed profile command failed: ' + result.stderr.trim());
      }
      return result.stdout;
    };
    run(process.execPath, [join(root, 'tools/prepare-profile.mjs'), dshHome, resolve(binary)]);
    const scope = join(dshHome, 'profiles/xros/node_modules/@deepseek-ai');
    assert.equal(await realpath(scope), await realpath(join(installation, 'node_modules/@deepseek-ai')));
    const dump = run(resolve(binary), ['--profile', 'xros', '--dump-config']);
    assert.match(dump, /model: deepseek-flash/u);
    assert.doesNotMatch(dump, /dsh-(?:base|tool-(?:bash|pwsh|fs|web|workflow|cordis)|terminal)/u);
    assert.match(run(resolve(binary), ['--profile', 'xros', '--', '--help']), /--json/u);
    const patch = join(trial, 'offline-audit.yml');
    await writeFile(
      patch,
      '- id: headless-runner\n  disabled: true\n- id: headless-startup\n  disabled: true\n',
    );
    if (bridge) {
      env.XROS_BRIDGE_EXECUTABLE = await realpath(bridge);
      env.XROS_BRIDGE_SOCKET = resolve(socket);
    }
    process.stdout.write(
      run(process.execPath, [
        join(root, 'tools/check-profile.mjs'),
        '--inspect',
        installation,
        patch,
        widgets ? 'widgets' : bridge ? 'scene' : 'offline', 'deepseek-official', 'deepseek-flash',
      ]),
    );
    for (const [provider, model] of [['openai', 'gpt-4.1-mini'], ['anthropic', 'claude-sonnet-4-6']]) {
      env.DSH_HOME = join(trial, provider);
      run(process.execPath, [join(root, 'tools/prepare-profile.mjs'), env.DSH_HOME, resolve(binary), provider, model]);
      process.stdout.write(run(process.execPath, [
        join(root, 'tools/check-profile.mjs'), '--inspect', installation, patch, 'offline', provider, model,
      ]));
    }
  } finally {
    await rm(trial, { recursive: true });
  }
}
