// SPDX-License-Identifier: GPL-3.0-or-later
import {
  appliedResult,
  compileLayout,
  layoutSchema,
  noArguments,
  presets,
  register,
} from '../dsh-xros-bridge/index.js';

export const name = 'xros-aether-theme';
export const inject = ['tools', 'xrosBridge'];

export function apply(ctx) {
  const bridge = ctx.get('xrosBridge');
  register(ctx, {
    name: 'xros_set_theme',
    description:
      '直接切换官方天象或主题，保留窗口原位，空桌面也可用。晴空 qingkong、流霞 liuxia、星野 xingye、灵透 lingtou、晶透 jingtou。由当前显示设备决定可用性。',
    parameters: {
      type: 'object',
      properties: { preset: { type: 'string', enum: presets } },
      required: ['preset'],
      additionalProperties: false,
    },
    result: appliedResult,
    execute(args, { signal }) {
      if (Object.keys(args).length !== 1 || !presets.includes(args.preset))
        throw new Error('Expected one official Aether preset.');
      return bridge.send('AG_XRUI_THEME_PRESET', args, signal);
    },
  });
  register(ctx, {
    name: 'xros_synthesize_theme',
    description:
      'Generate and apply a reversible procedural sky and glass palette using OKLCH hue and solar elevation.',
    parameters: {
      type: 'object',
      properties: {
        hue: { type: 'number', minimum: 0, exclusiveMaximum: 360 },
        altitude: { type: 'number', minimum: -90, maximum: 90 },
      },
      required: ['hue', 'altitude'],
      additionalProperties: false,
    },
    result: appliedResult,
    execute({ hue, altitude, ...extra }, { signal }) {
      if (
        Object.keys(extra).length ||
        !Number.isFinite(hue) ||
        hue < 0 ||
        hue >= 360 ||
        !Number.isFinite(altitude) ||
        Math.abs(altitude) > 90
      )
        throw new Error('Invalid solar palette.');
      return bridge.send(
        'AG_XRUI_THEME_SYNTHESIZE',
        {
          schema: 'xr-aether/1.0',
          name: 'Spatial palette',
          sky_field: {
            zenith: [0.82, 0.055, hue],
            horizon: [0.96, 0.035, hue],
            ground: [0.8, 0.025, hue],
            sun_altitude_deg: altitude,
            sun_azimuth_deg: hue,
          },
          glass_optics: {
            tint: [0.96, 0.02, hue],
            alpha: 0.78,
            foreground: [0.16, 0.01, hue],
            accent: [0.23, 0.06, hue],
          },
        },
        signal,
      );
    },
  });
  register(ctx, {
    name: 'xros_apply_layout_theme',
    description:
      'Apply a named window layout and official Aether theme in one reversible desktop transaction.',
    parameters: layoutSchema(true),
    result: appliedResult,
    execute: (args, { signal }) =>
      bridge.send('AG_XRUI_LAYOUT_INTENT', compileLayout(bridge, args, true), signal),
  });
  register(ctx, {
    name: 'xros_undo_scene',
    description: 'Undo the latest reversible desktop layout or theme transaction.',
    parameters: noArguments,
    result: appliedResult,
    execute: (_args, { signal }) => bridge.send('AG_XRUI_UNDO', {}, signal),
  });
}
