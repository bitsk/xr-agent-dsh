// SPDX-License-Identifier: GPL-3.0-or-later
import { join } from 'node:path';
import { bridgeProcess, noArguments, register } from '../dsh-xros-bridge/index.js';

export const name = 'xros-synapse';
export const inject = ['tools'];

const realms = ['waydroid', 'phone', 'cloud_android', 'windows', 'macos'];
const states = ['idle', 'active', 'frozen'];
const actions = ['pair', 'send_file', 'microphone', 'clipboard'];
const handle = /^o[0-9a-f]{48}$/u;
const object = (properties) => ({
  type: 'object', properties, required: Object.keys(properties), additionalProperties: false,
});
const choice = (values) => ({ type: 'string', enum: values });
const realmSchema = choice(realms);
const summary = object({
  realms: {
    type: 'array',
    items: object({
      realm: realmSchema,
      state: { oneOf: [choice(states), { type: 'null' }] },
      offers: { type: 'array', items: object({ id: { type: 'string' }, action: choice(actions) }) },
      windows: { type: 'integer' },
      notifications: { type: 'integer' },
    }),
  },
});

function anonymousRealm(row, index) {
  if (row.realm !== realms[index] || ![null, ...states].includes(row.state) ||
      !Number.isInteger(row.windows) || row.windows < 0 || row.windows > 32 ||
      !Number.isSafeInteger(row.notifications) || row.notifications < 0 ||
      !Array.isArray(row.offers) || row.offers.length > 16) {
    throw new Error('Invalid Synapse realm.');
  }
  const offers = row.offers.map(({ id, action }) => {
    if (typeof id !== 'string' || !handle.test(id) || !actions.includes(action)) {
      throw new Error('Invalid Synapse offer.');
    }
    return { id, action };
  });
  return { realm: row.realm, state: row.state, windows: row.windows, notifications: row.notifications, offers };
}

export function apply(ctx) {
  let client;
  async function request(message, signal) {
    const path = process.env.XROS_SYNAPSE_SOCKET ||
      (process.env.XDG_RUNTIME_DIR && join(process.env.XDG_RUNTIME_DIR, 'xr-synapse/control.sock'));
    client ??= bridgeProcess('client', undefined, process.env.XROS_SYNAPSE_EXECUTABLE || '/usr/bin/xr-synapse', path);
    try {
      return await client.exchange(message, signal);
    } catch (error) {
      await client?.close();
      client = undefined;
      throw error;
    }
  }
  ctx.effect(() => () => client?.close());

  register(ctx, {
    name: 'xros_synapse_status',
    description: 'Discover local realms and anonymous offers. A null state indicates an unavailable realm.',
    parameters: noArguments,
    result: summary,
    async execute(_args, { signal }) {
      const reply = await request({ op: 'status' }, signal);
      if (reply.ok !== true || !Array.isArray(reply.realms) || reply.realms.length !== realms.length) {
        throw new Error('Invalid Synapse inventory.');
      }
      return { realms: reply.realms.map(anonymousRealm) };
    },
  });

  register(ctx, {
    name: 'xros_open_android_app',
    description: 'Open one visible remote Android app by its exact launcher name or package. Use xros_apply_layout on the observed window handle after it maps.',
    parameters: object({ app: { type: 'string', minLength: 1, maxLength: 180 } }),
    result: object({ status: choice(['dispatched', 'unavailable']) }),
    async execute({ app }, { signal }) {
      if (typeof app !== 'string' || !app || app.length > 180) throw new Error('Invalid Android app name.');
      const reply = await request({ op: 'open_app', app }, signal);
      if (reply.ok === false) return { status: 'unavailable' };
      if (reply.ok !== true || reply.status !== 'dispatched') throw new Error('Invalid Android dispatch result.');
      return { status: 'dispatched' };
    },
  });

  function operation({ name, op, field, schema, statuses, validate, description }) {
    register(ctx, {
      name, description,
      parameters: object({ realm: realmSchema, [field]: schema }),
      result: object({ status: choice([...statuses, 'denied']) }),
      async execute(args, { signal }) {
        if (!args || Object.keys(args).length !== 2 || !realms.includes(args.realm) || !validate(args[field])) {
          throw new Error('Invalid Synapse request contract.');
        }
        const reply = await request({ op, realm: args.realm, [field]: args[field] }, signal);
        if (reply.ok === false) return { status: 'denied' };
        if (reply.ok !== true || !statuses.includes(reply.status)) throw new Error('Unexpected Synapse result.');
        return { status: reply.status };
      },
    });
  }

  operation({
    name: 'xros_synapse_request_gate', op: 'request_gate', field: 'offer',
    schema: { type: 'string', pattern: handle.source }, statuses: ['pending_physical'],
    validate: (value) => typeof value === 'string' && handle.test(value),
    description: 'Ask the physical confirmation panel for one provider-issued offer. Only the wearer can approve.',
  });
  operation({
    name: 'xros_synapse_schedule', op: 'schedule', field: 'state',
    schema: choice(['active', 'frozen']), statuses: ['already_applied', 'dispatched'],
    validate: (value) => ['active', 'frozen'].includes(value),
    description: 'Schedule an enrolled realm. Dispatched means the adapter still needs to acknowledge the state change.',
  });
}
