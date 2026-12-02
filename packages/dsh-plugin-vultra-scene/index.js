// SPDX-License-Identifier: GPL-3.0-or-later
import { appliedResult, compileLayout, layoutSchema, register } from '../dsh-xros-bridge/index.js';

export const name = 'xros-vultra-scene';
export const inject = ['tools', 'xrosBridge'];
const panel = 'xros-dsh-status';
const parameters = {
  type: 'object',
  properties: { status: { type: 'string', minLength: 1, maxLength: 128 } },
  required: ['status'],
  additionalProperties: false,
};

function statusText(args) {
  if (typeof args?.status !== 'string' || Object.keys(args).length !== 1
      || args.status.trim() === '' || [...args.status].length > 128 || Buffer.byteLength(args.status) > 256
      || /\p{Cc}/u.test(args.status)) {
    throw new Error('Status must be one bounded line of plain text.');
  }
  return args.status;
}

export function apply(ctx) {
  const bridge = ctx.get('xrosBridge');
  register(ctx, {
    name: 'xros_apply_layout',
    description: 'Arrange observed window handles with a named ergonomic layout. The order follows the template.',
    parameters: layoutSchema(),
    result: appliedResult,
    execute: (args, { signal }) => bridge.send('AG_XRUI_LAYOUT_INTENT', compileLayout(bridge, args), signal),
  });
  register(ctx, {
    name: 'xros_show_status',
    description: 'Show a passive status card in the current spatial scene for ten seconds.',
    parameters,
    result: appliedResult,
    execute: (args, { signal }) => bridge.send('AG_XRUI_SURFACE_UPSERT', {
      surface_id: panel,
      material: 'lumen.mist_card',
      size_preset: 'glance_card',
      ttl_ms: 10_000,
      widgets: [{ kind: 'status_chip', binding: 'status' }],
      data_model: { status: statusText(args) },
    }, signal),
  });
  register(ctx, {
    name: 'xros_update_status',
    description: 'Update the live status card value while preserving its pose and size.',
    parameters,
    result: appliedResult,
    execute: (args, { signal }) => bridge.send('AG_XRUI_DATA_MODEL_DELTA', {
      surface_id: panel,
      patch: [{ op: 'replace', path: '/data_model/status', value: statusText(args) }],
    }, signal),
  });
}
