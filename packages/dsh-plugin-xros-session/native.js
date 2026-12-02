// SPDX-License-Identifier: GPL-3.0-or-later
import { lstat } from 'node:fs/promises';
import { createConnection } from 'node:net';
import { isAbsolute, join } from 'node:path';
import { randomUUID } from 'node:crypto';

const apps = ['xr-files', 'xr-cinema'];
export async function discover(signal) {
  const active = [];
  for (const app of apps) {
    const dir = (app === 'xr-files' && process.env.XR_OPENXR_RUNTIME_DIR) || process.env.XDG_RUNTIME_DIR;
    if (!dir || !isAbsolute(dir)) throw new Error('Session runtime directory unavailable.');
    const path = join(dir, app, 'control.sock');
    let metadata;
    try {
      metadata = await lstat(path);
    } catch (error) {
      if (error.code === 'ENOENT') continue;
      throw new Error('Native control discovery failed.');
    }
    if (!metadata.isSocket() || metadata.uid !== process.getuid() || (metadata.mode & 0o077) !== 0)
      throw new Error('Native control socket is not private.');
    const id = randomUUID();
    await new Promise((resolve, reject) => {
      const socket = createConnection({
        path,
        signal: AbortSignal.any([signal, AbortSignal.timeout(6000)]),
      });
      let bytes = Buffer.alloc(0);
      let received = false;
      socket.on('error', (error) =>
        reject(new Error(error.name === 'AbortError' ? 'Native status probe timed out.' : 'Native status socket failed.')),
      );
      socket.on('connect', () =>
        socket.write(
          JSON.stringify({ protocol: 'xr-app-control.v1', id, command: { op: 'status' } }) + '\n',
        ),
      );
      socket.on('data', (chunk) => {
        bytes = Buffer.concat([bytes, chunk]);
        if (bytes.length > 16 * 1024) {
          socket.destroy(new Error('Response too large.'));
          return;
        }
        const end = bytes.indexOf(10);
        if (end < 0) return;
        let reply;
        try {
          reply = JSON.parse(bytes.subarray(0, end));
        } catch {
          socket.destroy(new Error('Invalid response.'));
          return;
        }
        received =
          reply?.protocol === 'xr-app-control.v1' &&
          reply.id === id &&
          reply.ok === true &&
          reply.state != null &&
          reply.error == null;
        socket.destroy();
      });
      socket.on('close', () =>
        received ? resolve() : reject(new Error('Native application rejected the status probe.')),
      );
    });
    active.push({ app, operations: ['status'] });
  }
  return { active };
}
