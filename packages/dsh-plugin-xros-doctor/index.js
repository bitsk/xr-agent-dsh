// SPDX-License-Identifier: GPL-3.0-or-later
import { noArguments, register } from '../dsh-xros-bridge/index.js';

export const name = 'xros-doctor';
export const inject = ['tools', 'xrosBridge'];

export function apply(ctx) {
  register(ctx, {
    name: 'xros_diagnose_scene',
    description: 'Read desktop readiness signals from the current semantic scene.',
    parameters: noArguments,
    result: {
      type: 'object',
      properties: {
        displayNegotiated: { type: 'boolean' },
        mappedWindows: { type: 'integer' },
        focusAvailable: { type: 'boolean' },
      },
      required: ['displayNegotiated', 'mappedWindows', 'focusAvailable'],
      additionalProperties: false,
    },
    async execute(_args, { signal }) {
      const scene = await ctx.get('xrosBridge').scene(signal);
      return {
        displayNegotiated: scene.displayNegotiated,
        mappedWindows: scene.windows.length,
        focusAvailable: scene.focus !== null,
      };
    },
  });
}
