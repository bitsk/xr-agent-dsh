// SPDX-License-Identifier: GPL-3.0-or-later
import { constants } from 'node:fs';
import { access, copyFile, mkdir, readFile, realpath, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { delimiter, dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const [destination, runtime, route, requestedModel, ...extra] = process.argv.slice(2);
if (!destination || extra.length || Boolean(route) !== Boolean(requestedModel)) {
  throw new Error('Usage: prepare-profile.mjs NEW_DSH_HOME [DSH_BIN_OR_INSTALLATION [PROVIDER MODEL]]');
}
const provider = route ?? 'deepseek-official';
const model = requestedModel ?? 'deepseek-flash';
if (!['deepseek-official', 'openai', 'anthropic'].includes(provider) || !/^[a-z0-9][a-z0-9.-]{0,79}$/u.test(model)) {
  throw new Error('Invalid model selection.');
}
const adapter = provider === 'deepseek-official'
  ? { name: '@deepseek-ai/dsh-llm-deepseek-api-key', config: { apiKeyEnv: 'DEEPSEEK_API_KEY' } }
  : { name: '@deepseek-ai/dsh-llm-pi-ai', config: {
      providers: { [provider]: { apiKeyEnv: provider.toUpperCase() + '_API_KEY', models: [{ id: model }] } },
    } };

async function runtimeScope() {
  let entry = runtime || process.env.XROS_DSH_INSTALLATION;
  if (!entry) {
    for (const dir of (process.env.PATH || '').split(delimiter).filter(isAbsolute)) {
      const bin = join(dir, 'dsh');
      try { await access(bin, constants.X_OK); } catch { continue; }
      entry = bin;
      break;
    }
  }
  if (!entry) throw new Error('The managed profile requires the installed DSH runtime.');
  const path = await realpath(entry);
  const installation = (await stat(path)).isDirectory() ? path : dirname(dirname(path));
  const pkg = JSON.parse(await readFile(join(installation, 'package.json'), 'utf8'));
  if (pkg.name !== '@deepseek-ai/dsh' || !/^0\.2\.(?:[2-9]|[1-9]\d+)(?:-rc\.\d+)?$/u.test(pkg.version)) {
    throw new Error('Unsupported DSH installation.');
  }
  const scope = await realpath(join(installation, 'node_modules', '@deepseek-ai'));
  if (!(await stat(scope)).isDirectory()) throw new Error('Missing DSH vendor packages.');
  return scope;
}

const vendor = await runtimeScope();
const home = resolve(destination);
await mkdir(home, { mode: 0o700 });
try {
  const profile = join(home, 'profiles', 'xros');
  const modules = join(profile, 'node_modules');
  const plugins = join(modules, '@openkylin-xr');
  await mkdir(plugins, { recursive: true });
  // Cordis resolves the patch's entries from its profile. A portable runtime
  // can be outside every Node search path of that disposable profile.
  await symlink(vendor, join(modules, '@deepseek-ai'), 'dir');
  const source = join(root, 'profiles', 'xros');
  await copyFile(join(source, 'package.json'), join(profile, 'package.json'));
  const template = await readFile(join(source, 'cordis.patch.yml.in'), 'utf8');
  const patch = template.replace('@provider-plugin@', '- ' + JSON.stringify({ id: 'llm-provider', ...adapter }))
    .replace('@provider@', JSON.stringify(provider)).replace('@model@', JSON.stringify(model));
  await writeFile(join(profile, 'cordis.patch.yml'), patch, { mode: 0o600 });
  for (const plugin of ['dsh-xros-bridge', 'dsh-plugin-vultra-scene', 'dsh-plugin-aether-theme',
    'dsh-plugin-xros-session', 'dsh-plugin-xros-doctor', 'dsh-plugin-synapse']) {
    await symlink(join(root, 'packages', plugin), join(plugins, plugin), 'dir');
  }
} catch (error) {
  await rm(home, { recursive: true, force: true });
  throw error;
}
