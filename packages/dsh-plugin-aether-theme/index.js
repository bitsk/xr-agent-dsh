// SPDX-License-Identifier: GPL-3.0-or-later
import { appliedResult, compileLayout, layoutSchema, noArguments, register } from '../dsh-xros-bridge/index.js';

export const name = 'xros-aether-theme';
export const inject = ['tools', 'xrosBridge'];

export function apply(ctx) {
  const bridge = ctx.get('xrosBridge');
  register(ctx, {
    name: 'xros_apply_layout_theme',
    description: 'Apply a named window layout and official Aether theme in one reversible desktop transaction.',
    parameters: layoutSchema(true),
    result: appliedResult,
    execute: (args, { signal }) => bridge.send('AG_XRUI_LAYOUT_INTENT', compileLayout(bridge, args, true), signal),
  });
  register(ctx, {
    name: 'xros_undo_scene',
    description: 'Undo the latest reversible desktop layout or theme transaction.',
    parameters: noArguments,
    result: appliedResult,
    execute: (_args, { signal }) => bridge.send('AG_XRUI_UNDO', {}, signal),
  });
}
