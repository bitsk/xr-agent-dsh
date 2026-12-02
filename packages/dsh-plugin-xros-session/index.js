// SPDX-License-Identifier: GPL-3.0-or-later
import {
  appliedResult,
  compileLayout,
  layoutSchema,
  noArguments,
  register,
} from '../dsh-xros-bridge/index.js';

import { discover } from './native.js';

export const name = 'xros-session';
export const inject = ['tools', 'xrosBridge'];

export function apply(ctx) {
  const bridge = ctx.get('xrosBridge');
  const capsules = new Map();
  register(ctx, {
    name: 'xros_native_tools',
    description:
      'Discover private native file and cinema control endpoints using read-only status probes.',
    parameters: noArguments,
    result: { type: 'object', properties: { active: { type: 'array' } }, required: ['active'] },
    execute: (_args, { signal }) => discover(signal),
  });
  register(ctx, {
    name: 'xros_save_capsule',
    description: 'Bind a layout and theme to a named in-session capsule.',
    parameters: {
      ...layoutSchema(true),
      properties: { ...layoutSchema(true).properties, slot: { enum: ['reading', 'desk', 'cinema'] } },
      required: [...layoutSchema(true).required, 'slot'],
    },
    result: appliedResult,
    execute({ slot, ...layout }) {
      if (!['reading', 'desk', 'cinema'].includes(slot)) throw new Error('Unknown capsule slot.');
      compileLayout(bridge, layout, true);
      capsules.set(slot, structuredClone(layout));
      return { applied: true };
    },
  });
  register(ctx, {
    name: 'xros_switch_capsule',
    description: 'Hot switch to a saved capsule using one reversible WM transaction.',
    parameters: {
      type: 'object',
      properties: { slot: { enum: ['reading', 'desk', 'cinema'] } },
      required: ['slot'],
      additionalProperties: false,
    },
    result: appliedResult,
    execute(args, { signal }) {
      if (Object.keys(args).length !== 1 || !capsules.has(args.slot))
        throw new Error('Unknown saved capsule.');
      return bridge.send(
        'AG_XRUI_LAYOUT_INTENT',
        compileLayout(bridge, capsules.get(args.slot), true),
        signal,
      );
    },
  });
  register(ctx, {
    name: 'xros_request_snapshot',
    description:
      'Request physical approval to snapshot the focused window. Returns pending status only.',
    parameters: {
      type: 'object',
      properties: { window: { type: 'string' } },
      required: ['window'],
      additionalProperties: false,
    },
    result: {
      type: 'object',
      properties: { pending: { type: 'boolean' }, rejection: { type: 'string' } },
      required: ['pending'],
    },
    async execute(args, { signal }) {
      if (Object.keys(args).length !== 1) throw new Error('Exactly one window is required.');
      const [target] = bridge.resolveWindows([args.window]);
      const result = await bridge.send('AG_XRUI_TRUSTED_GATE', { action: 'snapshot', target }, signal);
      return result.applied ? { pending: true } : { pending: false, rejection: result.rejection };
    },
  });
  register(ctx, {
    name: 'xros_scene_context',
    description:
      'Read anonymous window handles, focus and pointing candidates, and the active Aether theme.',
    parameters: noArguments,
    result: {
      type: 'object',
      properties: {
        windows: { type: 'array', items: { type: 'string' } },
        focus: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        aim: { type: 'array', items: { type: 'string' } },
        theme: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        displayNegotiated: { type: 'boolean' },
        fullscreen: { type: 'boolean' },
        narrowView: { type: 'boolean' },
      },
      required: ['windows', 'focus', 'aim', 'theme', 'displayNegotiated', 'fullscreen', 'narrowView'],
      additionalProperties: false,
    },
    execute: (_args, { signal }) => ctx.get('xrosBridge').scene(signal),
  });
}
