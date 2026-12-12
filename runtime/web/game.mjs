import crypto from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { rcon } from './rcon.mjs';
import { createMapSwitcher, currentMap } from './maps.mjs';

export function createGame({ password, steamId, mapsPath }) {
  // Polling and user actions share a single command queue. Only retry a refused connection.
  let tail = Promise.resolve();
  function send(command) {
    const request = tail.then(async () => {
      try {
        return await rcon(command, password);
      } catch (error) {
        if (error.code !== 'ECONNREFUSED') throw error;
        await delay(200);
        return rcon(command, password);
      }
    });
    tail = request.catch(() => {});
    return request;
  }

  async function status() {
    const text = await send('status');
    return {
      server: true,
      currentMap: currentMap(text),
      connected: text.includes(steamId) || /\b[1-9]\d* humans?\b/.test(text),
    };
  }

  async function refresh(item) {
    if (!(await status()).connected) return null;
    const id = crypto.randomBytes(12).toString('hex');
    const accepted = await send(
      `inspect_apply ${id} ${steamId} ${item?.kind || 'current'} ${item?.def || 0}`,
    );
    if (!accepted.includes('INSPECT_ACCEPTED ' + id)) {
      if (accepted.includes('choose a team')) throw new Error('请先选择阵营并出生，再应用饰品');
      if (accepted.includes('busy')) throw new Error('上一件饰品仍在应用，请稍候');
      throw new Error('饰品插件尚未就绪，请检查本地服务');
    }
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      await delay(150);
      const response = await send('inspect_result ' + id);
      const line = response.split(/\r?\n/).find((line) => line.trim().startsWith('{'));
      if (!line) continue;
      const result = JSON.parse(line);
      if (result.status === 'done') return result;
      if (result.status === 'error') throw new Error('应用未完成，' + result.error);
      if (result.status === 'missing') throw new Error('服务端已丢失本次请求，请重新应用');
    }
    throw new Error('等待游戏应用超时，请查看游戏状态后重试');
  }
  return { status, refresh, switchMap: createMapSwitcher({ mapsPath, send }) };
}
