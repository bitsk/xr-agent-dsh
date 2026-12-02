// SPDX-License-Identifier: GPL-3.0-or-later
import { copyFile, mkdir, symlink } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const args = process.argv.slice(2);
if (args.length !== 1) throw new Error('Usage: node tools/prepare-profile.mjs NEW_DSH_HOME');
const home = resolve(args[0]);
// The managed profile has its own home and never replaces user patches or state.
await mkdir(home, { mode: 0o700 });
const profile = join(home, 'profiles', 'xros');
const modules = join(profile, 'node_modules', '@openkylin-xr');
await mkdir(modules, { recursive: true });
for (const name of ['package.json', 'cordis.patch.yml']) {
  await copyFile(join(root, 'profiles', 'xros', name), join(profile, name));
}
for (const plugin of ['dsh-xros-bridge', 'dsh-plugin-vultra-scene', 'dsh-plugin-aether-theme',
  'dsh-plugin-xros-session', 'dsh-plugin-xros-doctor', 'dsh-plugin-synapse']) {
  await symlink(join(root, 'packages', plugin), join(modules, plugin), 'dir');
}
