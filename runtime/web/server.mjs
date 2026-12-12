import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { base, readJSON, secretsPath, webPort } from './paths.mjs';
import { json, readInput, serveFile } from './http.mjs';
import { loadCatalog } from './catalog.mjs';
import { createPreviewCache } from './preview-cache.mjs';
import { MAPS } from './maps.mjs';
import { createGroupStore, planGroup, applyGroupPlan } from './outfit-groups.mjs';
import { createEquipmentStore } from './equipment-store.mjs';
import { createControls } from './controls.mjs';
import { createGame } from './game.mjs';

const data = path.join(base, 'data');
const csgo = path.join(base, 'server/game/csgo');
const secrets = readJSON(secretsPath);
const { steamId } = readJSON(path.join(data, 'profile.json'));
const token = secrets.webToken || crypto.randomBytes(24).toString('hex');
const hosts = new Set(['127.0.0.1:' + webPort, 'localhost:' + webPort]);
const mapsPath = path.join(csgo, 'maps');
const catalog = loadCatalog(path.join(csgo, 'addons/counterstrikesharp/plugins/WeaponPaints/data'));
const previews = createPreviewCache(catalog.items, path.join(data, 'preview-images'));
const groups = createGroupStore(path.join(data, 'outfit-groups.json'), path.join(data, 'presets.json'));
const equipment = createEquipmentStore(secrets.database, steamId, catalog.lookup);
const game = createGame({ steamId, mapsPath, password: secrets.rconPassword });
const controls = createControls(mapsPath, game);

async function getState() {
  const [saved, status] = await Promise.all([
    equipment.list().catch(() => null),
    game.status().catch(() => ({ server: false, connected: false, currentMap: null })),
  ]);
  return {
    ...status,
    database: saved !== null,
    saved: saved ?? [],
    skins: catalog.items.length,
    operation: controls.operation,
    connection: 'connect 127.0.0.1:27015',
  };
}

async function apply(input) {
  const value = catalog.validate(input);
  const item = catalog.lookup(value);
  await equipment.persist([value]);
  let applied = null;
  let notice = '配装已写入数据库。进入地图并出生后，请再次应用所选饰品。';
  try {
    applied = await game.refresh(item);
    if (applied?.focus === 'selected') notice = `已应用并切换到${item.group}。`;
    else if (applied?.focus === 'preserved') notice = '已应用，并保留当前持有视角。';
    else if (applied) notice = '已应用，未能确认视角切换，请手动切换。';
  } catch (error) {
    notice = '配装已写入数据库，游戏内应用未完成。' + error.message;
  }
  return { ok: true, refreshed: Boolean(applied), notice, item: value, applied };
}

async function get(url, response) {
  switch (url.pathname) {
    case '/api/session':
      return json(response, 200, { token });
    case '/api/bootstrap': {
      const maps = MAPS.map((map) => ({
        ...map,
        available: fs.existsSync(path.join(mapsPath, map.id + '.vpk')),
      }));
      return json(response, 200, {
        token,
        catalog: catalog.browserItems,
        stickers: catalog.stickers,
        maps,
      });
    }
    case '/api/state':
      return json(response, 200, await getState());
    case '/api/groups':
      return json(response, 200, { groups: groups.list() });
    case '/api/presets':
      return json(
        response,
        200,
        groups.list().flatMap((g) => g.items),
      );
    default:
      return serveFile(url, response, previews);
  }
}

async function post(route, input, response) {
  const ok = (data) => json(response, 200, { ok: true, ...data });
  switch (route) {
    case '/api/control/start':
      return json(response, 202, controls.control('start', input));
    case '/api/control/stop':
      return json(response, 202, controls.control('stop'));
    case '/api/map':
      return ok(await controls.changeMap(input.mapId));
    case '/api/groups/create':
      return ok({ group: groups.create(input.name) });
    case '/api/groups/delete':
      groups.remove(input.groupId, input.confirmed);
      return ok();
    case '/api/groups/item/save': {
      const value = catalog.validate(input);
      const title = String(input.title || catalog.lookup(value).name).slice(0, 120);
      return ok({ item: groups.save(input.groupId, { ...value, title }) });
    }
    case '/api/groups/item/delete':
      groups.removeItem(input.groupId, input.itemId);
      return ok();
    case '/api/groups/apply':
      return ok(
        await controls.exclusiveApply(() => {
          const plan = planGroup(groups.get(input.groupId).items, catalog.validate, catalog.lookup);
          return applyGroupPlan(plan, equipment.persist, game.refresh);
        }),
      );
    case '/api/apply':
      return ok(await controls.exclusiveApply(() => apply(input)));
    case '/api/refresh': {
      const applied = await controls.exclusiveApply(() => game.refresh());
      const notice = applied ? '已刷新当前持有的装备。' : '请先连接本地服务器并选择阵营，再刷新。';
      return ok({ refreshed: Boolean(applied), applied, notice });
    }
    case '/api/presets':
      return json(response, 409, { error: '请刷新页面，选择组合再保存搭配。' });
    default:
      return json(response, 404, { error: '找不到页面' });
  }
}

const server = http.createServer(async (request, response) => {
  try {
    const { host, origin } = request.headers;
    if (!hosts.has(host)) return json(response, 403, { error: '只允许本机访问' });
    const url = new URL(request.url, 'http://' + host);
    if (request.method === 'GET') return await get(url, response);
    if (request.method !== 'POST') return json(response, 405, { error: '请求方式不支持' });
    if (origin !== undefined && origin !== 'http://' + host) {
      return json(response, 403, { code: 'ORIGIN_REJECTED', error: '请通过本地控制台地址打开页面' });
    }
    if (request.headers['x-inspect-token'] !== token) {
      return json(response, 403, { code: 'SESSION_EXPIRED', error: '页面验证已更新，请重试' });
    }
    await post(url.pathname, await readInput(request), response);
  } catch (error) {
    if (response.destroyed || response.headersSent) return;
    let message = error.message;
    if (error.code === 'ER_NO_SUCH_TABLE') message = '饰品插件尚未完成初始化，请检查数据库。';
    if (['ECONNREFUSED', 'ETIMEDOUT'].includes(error.code))
      message = '本地服务尚未启动，请先点击“启动检视”。';
    json(response, error.status || 400, { error: message });
  }
});

server.listen(webPort, '127.0.0.1', () => console.log('CS2 本地检视面板 http://127.0.0.1:' + webPort));
async function close() {
  server.close();
  await equipment.close();
}
process.on('SIGTERM', close);
process.on('SIGINT', close);
