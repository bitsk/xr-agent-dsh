// SPDX-License-Identifier: GPL-3.0-or-later
import { noArguments, register } from '../dsh-xros-bridge/index.js';

export const name = 'xros-doctor';
export const inject = ['tools', 'xrosBridge'];

export function apply(ctx) {
  register(ctx, {
    name: 'xros_recovery_advice',
    description:
      'Re-observe the WM through a new bridge connection and return safe recovery recommendations for the observed symptoms.',
    parameters: noArguments,
    result: {
      type: 'object',
      properties: { checks: { type: 'array' }, advice: { type: 'array' } },
      required: ['checks', 'advice'],
    },
    async execute(_args, { signal }) {
      const scene = await ctx.get('xrosBridge').scene(signal);
      const checks = ['wm_socket_responded', 'semantic_bridge_responded'];
      const advice = [];
      if (!scene.displayNegotiated) advice.push('inspect_renderer_view_negotiation');
      if (!scene.windows.length) advice.push('check_surface_provider_connection');
      if (scene.windows.length && !scene.focus) advice.push('request_user_focus');
      return { checks, advice };
    },
  });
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
