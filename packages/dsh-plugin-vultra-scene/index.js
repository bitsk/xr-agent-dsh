// SPDX-License-Identifier: GPL-3.0-or-later
import {
  appliedResult,
  compileLayout,
  layoutSchema,
  noArguments,
  register,
} from '../dsh-xros-bridge/index.js';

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
  if (
    typeof args?.status !== 'string' ||
    Object.keys(args).length !== 1 ||
    args.status.trim() === '' ||
    [...args.status].length > 128 ||
    Buffer.byteLength(args.status) > 256 ||
    /\p{Cc}/u.test(args.status)
  ) {
    throw new Error('Status must be one bounded line of plain text.');
  }
  return args.status;
}

export function apply(ctx) {
  const bridge = ctx.get('xrosBridge');
  register(ctx, {
    name: 'xros_companion_presence',
    description: 'Dock the companion, indicate an observed window, or show task progress.',
    parameters: {
      type: 'object',
      properties: {
        state: { enum: ['docked', 'deictic', 'working'] },
        window: { type: 'string' },
        progress_percent: { type: 'integer', minimum: 0, maximum: 100 },
      },
      required: ['state'],
      additionalProperties: false,
    },
    result: appliedResult,
    execute(args, { signal }) {
      let payload;
      if (args.state === 'docked' && Object.keys(args).length === 1) payload = { state: 'docked' };
      else if (
        args.state === 'deictic' &&
        typeof args.window === 'string' &&
        Object.keys(args).length === 2
      )
        payload = { state: 'deictic', target: bridge.resolveWindows([args.window])[0] };
      else if (
        args.state === 'working' &&
        Number.isInteger(args.progress_percent) &&
        args.progress_percent >= 0 &&
        args.progress_percent <= 100 &&
        Object.keys(args).length === 2
      )
        payload = { ...args };
      else throw new Error('Invalid companion state arguments.');
      return bridge.send('AG_XRUI_COMPANION_PRESENCE', payload, signal);
    },
  });
  register(ctx, {
    name: 'xros_show_controls',
    description: '显示中文阅读空间控制面板，调节阅读环境。',
    parameters: noArguments,
    result: appliedResult,
    execute: (_args, { signal }) =>
      bridge.send(
        'AG_XRUI_SURFACE_UPSERT',
        {
          surface_id: 'xros-controls',
          material: 'lumen.mist_card',
          size_preset: 'inspector_panel',
          ttl_ms: 120000,
          widgets: [
            { kind: 'label', text: '阅读空间 · 环境调节' },
            { kind: 'spatial_button', label: '应用到工作区', action: 'apply', hit_deg: 2.4 },
            {
              kind: 'toggle_pill',
              label: '专注阅读',
              action: 'enabled',
              binding: 'enabled',
              hit_deg: 2.4,
            },
            {
              kind: 'precision_slider',
              label: '环境亮度',
              action: 'level',
              binding: 'level',
              min: 0,
              max: 100,
              step: 5,
              hit_deg: 2.4,
            },
            {
              kind: 'option_carousel',
              label: '场景模式',
              action: 'mode',
              binding: 'mode',
              options: ['阅读', '工作'],
              hit_deg: 2.4,
            },
          ],
          data_model: { enabled: false, level: 50, mode: '阅读' },
        },
        signal,
      ),
  });
  register(ctx, {
    name: 'xros_consume_events',
    description:
      'Consume pending native control actions and approval notifications. Apply user changes to this card.',
    parameters: noArguments,
    result: {
      type: 'object',
      properties: { events: { type: 'array' }, updated: appliedResult },
      required: ['events'],
    },
    async execute(_args, { signal }) {
      const events = bridge.takeEvents();
      const values = new Map(
        events
          .filter((e) => e.kind === 'widget_action' && e.action !== 'apply')
          .map((e) => [e.action, e.value]),
      );
      if (!values.size) return { events };
      const patch = [...values].map(([key, value]) => ({
        op: 'replace',
        path: '/data_model/' + key,
        value,
      }));
      const updated = await bridge.send(
        'AG_XRUI_DATA_MODEL_DELTA',
        { surface_id: 'xros-controls', patch },
        signal,
      );
      return { events, updated };
    },
  });
  register(ctx, {
    name: 'xros_arrange_pointed',
    description: '按实时射线处理“这个”“这两个”。read 聚焦所指窗口，compare 并排两条射线指向的窗口，left/right 把所指窗口放在焦点窗口的左/右侧。目标不明时请用户重新指向。',
    parameters: {
      type: 'object', additionalProperties: false, required: ['intent'],
      properties: { intent: { enum: ['read', 'compare', 'left', 'right'] } },
    },
    result: appliedResult,
    async execute(args, { signal }) {
      if (Object.keys(args).length !== 1 || !['read', 'compare', 'left', 'right'].includes(args.intent))
        throw new Error('Invalid pointing intent.');
      const { aim, focus } = await bridge.scene(signal);
      const { intent } = args;
      if (aim.length !== (intent === 'compare' ? 2 : 1))
        return { applied: false, rejection: 'point_again' };
      let windows = aim;
      if (intent === 'left' || intent === 'right') {
        if (!focus || focus === aim[0]) return { applied: false, rejection: 'focus_other_window' };
        windows = intent === 'left' ? [aim[0], focus] : [focus, aim[0]];
      }
      return bridge.send('AG_XRUI_LAYOUT_INTENT', compileLayout(bridge, {
        template: intent === 'read' ? 'focus_reading' : 'side_by_side_compare',
        windows, pitch_deg: 0, distance_m: 1.65,
      }), signal);
    },
  });
  register(ctx, {
    name: 'xros_apply_layout',
    description:
      'Arrange observed window handles with a named ergonomic layout. The order follows the template.',
    parameters: layoutSchema(),
    result: appliedResult,
    execute: (args, { signal }) =>
      bridge.send('AG_XRUI_LAYOUT_INTENT', compileLayout(bridge, args), signal),
  });
  register(ctx, {
    name: 'xros_show_status',
    description: 'Show a passive status card in the current spatial scene for ten seconds.',
    parameters,
    result: appliedResult,
    execute: (args, { signal }) =>
      bridge.send(
        'AG_XRUI_SURFACE_UPSERT',
        {
          surface_id: panel,
          material: 'lumen.mist_card',
          size_preset: 'glance_card',
          ttl_ms: 10_000,
          widgets: [{ kind: 'status_chip', binding: 'status' }],
          data_model: { status: statusText(args) },
        },
        signal,
      ),
  });
  register(ctx, {
    name: 'xros_update_status',
    description: 'Update the live status card value while preserving its pose and size.',
    parameters,
    result: appliedResult,
    execute: (args, { signal }) =>
      bridge.send(
        'AG_XRUI_DATA_MODEL_DELTA',
        {
          surface_id: panel,
          patch: [{ op: 'replace', path: '/data_model/status', value: statusText(args) }],
        },
        signal,
      ),
  });
}
