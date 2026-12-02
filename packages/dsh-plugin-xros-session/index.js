// SPDX-License-Identifier: GPL-3.0-or-later
import { noArguments, register } from '../dsh-xros-bridge/index.js';

export const name = 'xros-session';
export const inject = ['tools', 'xrosBridge'];

export function apply(ctx) {
  register(ctx, {
    name: 'xros_scene_context',
    description: 'Read anonymous window handles, focus and pointing candidates, and the active Aether theme.',
    parameters: noArguments,
    result: {
      type: 'object',
      properties: {
        windows: { type: 'array', items: { type: 'string' } },
        focus: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        aim: { type: 'array', items: { type: 'string' } },
        theme: { oneOf: [{ type: 'string' }, { type: 'null' }] },
        displayNegotiated: { type: 'boolean' },
      },
      required: ['windows', 'focus', 'aim', 'theme', 'displayNegotiated'],
      additionalProperties: false,
    },
    execute: (_args, { signal }) => ctx.get('xrosBridge').scene(signal),
  });
}
