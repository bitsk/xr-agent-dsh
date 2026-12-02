// SPDX-License-Identifier: GPL-3.0-or-later
import { spawn } from 'node:child_process';
import { isAbsolute } from 'node:path';

export const name = 'xros-bridge';
const MAX_RECORD_BYTES = 64 * 1024;
const ACTION_TIMEOUT_MS = 12_000;
const themeId = /^aether\.(qingkong|liuxia|xingye|lingtou|jingtou|generated\.[0-9a-f]{16})$/u;

function bridgeProcess(mode, onEvent) {
  const binary = process.env.XROS_BRIDGE_EXECUTABLE;
  const socket = process.env.XROS_BRIDGE_SOCKET;
  if (!binary || !isAbsolute(binary) || !socket || !isAbsolute(socket)) {
    throw new Error('The XROS bridge executable and desktop socket require absolute operator paths.');
  }
  const child = spawn(binary, [mode, socket], {
    shell: false,
    cwd: '/',
    env: {},
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let terminalError;
  let request;
  let buffer = Buffer.alloc(0);
  let closed = false;
  const exit = new Promise((resolve) => {
    child.once('close', () => {
      closed = true;
      fail('The desktop bridge disconnected. A pending operation may have taken effect.');
      resolve();
    });
  });

  function fail(message) {
    terminalError ??= new Error(message);
    request?.reject(terminalError);
    request = undefined;
    if (!closed) child.kill('SIGKILL');
  }
  child.on('error', () => fail('The desktop bridge could not start.'));
  child.stdin.on('error', () => fail('The desktop bridge rejected its input stream.'));
  child.stdout.on('data', (chunk) => {
    buffer = Buffer.concat([buffer, chunk]);
    let end;
    while ((end = buffer.indexOf(10)) >= 0) {
      if (end > MAX_RECORD_BYTES) {
        fail('The desktop bridge record exceeded its size limit.');
        return;
      }
      const line = buffer.subarray(0, end).toString('utf8');
      buffer = buffer.subarray(end + 1);
      let record;
      try {
        record = JSON.parse(line);
      } catch {
        fail('The desktop bridge returned invalid JSON.');
        return;
      }
      if (mode === 'agent' && record?.event) {
        try {
          onEvent(record);
        } catch {
          fail('Invalid event or full XROS event queue.');
          return;
        }
        continue;
      }
      if (!request) {
        if (mode === 'scene') continue;
        fail('The desktop bridge returned an unexpected record.');
        return;
      }
      request.resolve(record);
      request = undefined;
    }
    if (buffer.length > MAX_RECORD_BYTES) fail('The desktop bridge record exceeded its size limit.');
  });

  return {
    async exchange(input, signal) {
      if (terminalError) throw terminalError;
      if (request) throw new Error('A desktop bridge operation is already pending.');
      const bound = AbortSignal.any([signal, AbortSignal.timeout(ACTION_TIMEOUT_MS)]);
      bound.throwIfAborted();
      const abort = () => fail('The desktop bridge operation was canceled. Its result is unavailable.');
      bound.addEventListener('abort', abort, { once: true });
      try {
        return await new Promise((resolve, reject) => {
          request = { resolve, reject };
          if (input !== undefined) child.stdin.write(JSON.stringify(input) + '\n');
        });
      } catch (error) {
        if (terminalError) await exit;
        throw error;
      } finally {
        bound.removeEventListener('abort', abort);
      }
    },
    async close() {
      if (!closed) child.kill('SIGTERM');
      const timeout = setTimeout(() => {
        if (!closed) child.kill('SIGKILL');
      }, 500);
      try {
        await exit;
      } finally {
        clearTimeout(timeout);
      }
    },
  };
}

export function apply(ctx) {
  let agent;
  const events = [];
  const acceptEvent = (record) => {
    if (events.length >= 64) throw new Error('Event queue full.');
    if (record.event === 'snapshot_decision' && typeof record.approved === 'boolean') {
      events.push({ kind: 'snapshot_decision', approved: record.approved });
      return;
    }
    const p = record.payload;
    if (
      record.event !== 'widget_action' ||
      p?.surface_id !== 'xros-controls' ||
      !['apply', 'level', 'enabled', 'mode'].includes(p.action)
    )
      throw new Error('Unknown event.');
    if (
      !(
        (p.action === 'apply' && p.value === null) ||
        (p.action === 'level' && Number.isFinite(p.value) && p.value >= 0 && p.value <= 100) ||
        (p.action === 'enabled' && typeof p.value === 'boolean') ||
        (p.action === 'mode' && ['read', 'work'].includes(p.value))
      )
    )
      throw new Error('Invalid action value.');
    events.push({ kind: 'widget_action', action: p.action, value: p.value });
  };
  let readingScene = false;
  let windows = new Map();
  let nextAlias = 1;
  const scene = async (signal) => {
    if (readingScene) throw new Error('A desktop observation is already pending.');
    signal.throwIfAborted();
    const reader = bridgeProcess('scene');
    readingScene = true;
    try {
      const record = await reader.exchange(undefined, signal);
      const payload = record?.parameters;
      if (record?.operation !== 'deixis' || !Array.isArray(payload?.windows)) {
        throw new Error('The desktop bridge did not return a semantic scene.');
      }
      if (payload.windows.length > 128)
        throw new Error('The spatial scene exceeds the observation limit.');
      const observed = new Map();
      for (const { surface_id: id } of payload.windows) {
        if (typeof id !== 'string')
          throw new Error('The desktop bridge returned an invalid window identity.');
        observed.set(id, windows.get(id) ?? `w${nextAlias++}`);
      }
      windows = observed;
      return {
        windows: [...windows.values()],
        focus: windows.get(payload.focused_target?.surface_id) ?? null,
        aim: [
          ...new Set(
            (payload.ray_targets ?? [])
              .filter((hit) => hit.target_kind === 'surface')
              .map((hit) => windows.get(hit.id))
              .filter((alias) => alias !== undefined),
          ),
        ],
        theme:
          typeof payload.aether_theme === 'string' && themeId.test(payload.aether_theme)
            ? payload.aether_theme
            : null,
        displayNegotiated: Number.isFinite(payload.horizontal_fov_deg),
        narrowView: Number.isFinite(payload.horizontal_fov_deg) && payload.horizontal_fov_deg < 50,
        fullscreen: payload.focused_target?.fullscreen === true,
      };
    } finally {
      await reader.close();
      readingScene = false;
    }
  };
  const send = async (type, payload, signal) => {
    signal.throwIfAborted();
    agent ??= bridgeProcess('agent', acceptEvent);
    const result = await agent.exchange({ type, payload }, signal);
    if (result?.applied === true) return { applied: true };
    // Rejection reasons originate in WM/bridge internals and can include
    // local surface identities. Return only their typed classification.
    if (!['invalid_message', 'constraint_violation', 'operation_rejected'].includes(result?.rejected)) {
      throw new Error('The desktop bridge did not return an operation result.');
    }
    return { applied: false, rejection: result.rejected };
  };
  ctx.provide('xrosBridge', {
    scene,
    send,
    takeEvents: () => events.splice(0),
    resolveWindows(aliases) {
      const ids = new Map([...windows].map(([id, alias]) => [alias, id]));
      return aliases.map((alias) => {
        const id = ids.get(alias);
        if (id === undefined)
          throw new Error('Refresh the spatial scene before using this window handle.');
        return id;
      });
    },
  });
  ctx.effect(() => () => agent?.close());
}

const object = (properties, required = Object.keys(properties)) => ({
  type: 'object',
  properties,
  required,
  additionalProperties: false,
});
export const noArguments = object({});
function requireNoArguments(args) {
  if (!args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length) {
    throw new Error('This operation takes no arguments.');
  }
}

export function register(ctx, { name, description, parameters, result, execute }) {
  ctx.tools.register({
    name,
    description,
    parameters,
    execute(args, context) {
      if (parameters === noArguments) requireNoArguments(args);
      return execute(args, context);
    },
    output: {
      schema: result,
      render: (_args, value) => [{ type: 'text', text: JSON.stringify(value) }],
    },
  });
}

export const appliedResult = {
  type: 'object',
  properties: {
    applied: { type: 'boolean' },
    rejection: { type: 'string' },
  },
  required: ['applied'],
  additionalProperties: false,
};

const templates = { cockpit_arc: 3, focus_reading: 1, passthrough_hud: 1, side_by_side_compare: 2 };
const presets = ['qingkong', 'liuxia', 'xingye', 'lingtou', 'jingtou'];
export function layoutSchema(withPreset = false) {
  const fields = {
    template: { type: 'string', enum: Object.keys(templates) },
    windows: {
      type: 'array',
      items: { type: 'string', pattern: '^w[1-9][0-9]*$' },
      minItems: 1,
      maxItems: 3,
    },
    pitch_deg: { type: 'number', minimum: -25, maximum: 10 },
    distance_m: { type: 'number', minimum: 0.6, maximum: 4 },
  };
  if (withPreset) fields.preset = { type: 'string', enum: presets };
  return object(fields);
}

export function compileLayout(bridge, args, withPreset = false) {
  if (
    !args ||
    typeof args !== 'object' ||
    Array.isArray(args) ||
    !Object.hasOwn(templates, args.template) ||
    Object.keys(args).length !== (withPreset ? 5 : 4) ||
    !Array.isArray(args.windows) ||
    args.windows.length !== templates[args.template] ||
    new Set(args.windows).size !== args.windows.length ||
    !Number.isFinite(args.pitch_deg) ||
    args.pitch_deg < -25 ||
    args.pitch_deg > 10 ||
    !Number.isFinite(args.distance_m) ||
    args.distance_m < 0.6 ||
    args.distance_m > 4 ||
    (withPreset && !presets.includes(args.preset))
  ) {
    throw new Error('The requested spatial layout is outside its typed contract.');
  }
  return {
    template: args.template,
    targets: bridge.resolveWindows(args.windows),
    pitch_deg: args.pitch_deg,
    distance_m: args.distance_m,
    ...(withPreset ? { aether_preset: args.preset } : {}),
  };
}
