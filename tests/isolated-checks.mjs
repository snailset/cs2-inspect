import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mysql from 'mysql2/promise';
import { base, readJSON, secretsPath } from './paths.mjs';
const secrets = readJSON(secretsPath);
assert.equal(secrets.database.port, 13307, 'This test must never use the live database');
const connection = await mysql.createConnection({ ...secrets.database, connectTimeout: 5000 });
try {
  const [tables] = await connection.query('SHOW TABLES');
  assert.equal(tables.length, 6);
  const [rows] = await connection.query('SELECT COUNT(*) AS total FROM wp_player_skins');
  assert.equal(rows[0].total, 0);
} finally {
  await connection.end();
}
const url = 'http://127.0.0.1:17831';
const bootstrap = await (await fetch(`${url}/api/bootstrap`)).json();
for (const file of [
  '/',
  '/style.css',
  '/help',
  '/app.js',
  '/library.js',
  '/editor.js',
  '/outfits.js',
  '/map-picker.js',
  '/api-client.js',
]) {
  const response = await fetch(url + file);
  assert.equal(response.status, 200, file);
  assert.ok((await response.text()).length > 100, file);
}
for (const route of ['/server.mjs', '/data/secrets.json', '/paths.mjs']) {
  assert.equal((await fetch(url + route)).status, 404);
}
const agents = bootstrap.catalog.filter((item) => item.kind === 'agent');
assert.equal(bootstrap.catalog.length - agents.length, 2161);
assert.deepEqual(
  [2, 3].map((team) => agents.filter((item) => item.team === team).length),
  [34, 29],
);
const agent = agents.find((item) => item.def === 4613);
assert.ok(agent && agent.paint === 0);
assert.ok(bootstrap.catalog.every((item) => /^\/images\/\d+\/\d+\.png$/.test(item.preview)));
let previewDownloads = 0;
for (const [def, paint] of [
  [7, 44],
  [515, 38],
  [5030, 10037],
  [agent.def, agent.paint],
]) {
  const response = await fetch(`${url}/images/${def}/${paint}.png`);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'), 'image/png');
  if (response.headers.get('x-preview-cache') === 'miss') previewDownloads++;
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.ok(bytes.length > 1000);
  const second = await fetch(`${url}/images/${def}/${paint}.png`);
  assert.equal(second.headers.get('x-preview-cache'), 'hit');
  await second.arrayBuffer();
  assert.ok(fs.existsSync(path.join(base, `data/preview-images/${def}-${paint}.png`)));
}
assert.equal((await fetch(`${url}/images/99999/999999.png`)).status, 404);
const invalid = await fetch(`${url}/api/refresh`, {
  method: 'POST',
  headers: { 'X-Inspect-Token': 'invalid' },
});
assert.equal(invalid.status, 403);
assert.equal((await invalid.json()).code, 'SESSION_EXPIRED');
const foreign = await fetch(`${url}/api/refresh`, {
  method: 'POST',
  headers: { Origin: 'https://example.com', 'X-Inspect-Token': bootstrap.token },
});
assert.equal(foreign.status, 403);
assert.equal((await foreign.json()).code, 'ORIGIN_REJECTED');
const post = async (route, body, status = 200) => {
  const response = await fetch(url + route, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Inspect-Token': bootstrap.token },
    body: JSON.stringify(body),
  });
  const result = await response.json();
  assert.equal(response.status, status, JSON.stringify(result));
  return result;
};
const list = async () => (await (await fetch(url + '/api/groups')).json()).groups;
const initial = await list();
assert.equal(initial.length, 1);
assert.equal(initial[0].id, 'default');
assert.equal(initial[0].locked, true);
assert.equal(initial[0].items.length, 0);
await post('/api/groups/delete', { groupId: 'default', confirmed: true }, 400);
const group = (await post('/api/groups/create', { name: '整组测试' })).group;
await post('/api/groups/create', { name: '整组测试' }, 400);
await post('/api/groups/apply', { groupId: group.id }, 400);
const picks = [
  [7, 44],
  [61, 818],
  [515, 38],
  [5030, 10073],
].map(([def, paint]) => ({ def, paint, seed: 7, wear: 0.03 }));
for (const invalid of [
  { seed: '' },
  { wear: null },
  { seed: 1001 },
  { wear: 1.01 },
  { stickers: [{ id: -2 }] },
]) {
  await post('/api/groups/item/save', { ...picks[0], ...invalid, groupId: group.id }, 400);
}
await post('/api/groups/create', { name: 'x'.repeat(33000) }, 413);
await post('/api/groups/item/save', picks[0], 404);
for (const item of picks) await post('/api/groups/item/save', { ...item, groupId: group.id });
const agentPreset = (
  await post('/api/groups/item/save', { def: agent.def, paint: agent.paint, groupId: group.id })
).item;
assert.ok(!('seed' in agentPreset) && !('wear' in agentPreset));
const applied = await post('/api/groups/apply', { groupId: group.id });
assert.equal(applied.refreshed, true);
assert.equal(applied.savedCount, 5);
assert.equal(applied.equippedCount, 5);
const db = await mysql.createConnection({ ...secrets.database, connectTimeout: 5000 });
try {
  const [rows] = await db.query(
    'SELECT weapon_team,weapon_defindex,weapon_paint_id FROM wp_player_skins ORDER BY weapon_team,weapon_defindex',
  );
  assert.equal(rows.length, 8);
  for (const team of [2, 3])
    for (const item of picks)
      assert.ok(
        rows.some(
          (r) =>
            r.weapon_team === team && r.weapon_defindex === item.def && r.weapon_paint_id === item.paint,
        ),
      );
  const [knives] = await db.query('SELECT knife FROM wp_player_knife');
  assert.equal(knives.length, 2);
  assert.ok(knives.every((r) => r.knife === 'weapon_knife_butterfly'));
  const [gloves] = await db.query('SELECT weapon_defindex FROM wp_player_gloves');
  assert.equal(gloves.length, 2);
  assert.ok(gloves.every((r) => r.weapon_defindex === 5030));
  const [models] = await db.execute('SELECT agent_ct,agent_t FROM wp_player_agents WHERE steamid=?', [
    '76561198000000000',
  ]);
  assert.equal(models.length, 1);
  assert.equal(models[0].agent_ct, agent.entity);
  assert.equal(models[0].agent_t, agent.entity);
} finally {
  await db.end();
}
const calls = fs
  .readFileSync(path.join(base, 'logs/fixture-applies.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map(JSON.parse);
assert.deepEqual(
  calls.map((c) => c.def),
  [7, 61, 515, agent.def, 5030],
);
assert.equal(new Set(calls.map((c) => c.id)).size, 5);
assert.equal(calls.find((c) => c.def === agent.def).kind, 'agent');
const saved = (await list()).find((g) => g.id === group.id);
await post('/api/groups/item/delete', { groupId: group.id, itemId: saved.items[0].id });
assert.equal((await list()).find((g) => g.id === group.id).items.length, 4);
await post('/api/groups/delete', { groupId: group.id }, 400);
assert.ok((await list()).some((g) => g.id === group.id));
await post('/api/groups/delete', { groupId: group.id, confirmed: true });
assert.deepEqual(
  (await list()).map((g) => g.id),
  ['default'],
);
await post('/api/presets', picks[0], 409);
assert.equal(bootstrap.maps.length, 10);
assert.equal(bootstrap.maps[0].id, 'de_dust2');
assert.ok(bootstrap.maps.every((map) => map.available));
for (const map of bootstrap.maps) {
  const icon = await fetch(url + map.icon);
  assert.equal(icon.status, 200);
  assert.equal(icon.headers.get('content-type'), 'image/png');
  assert.ok((await icon.arrayBuffer()).byteLength > 1000);
}
assert.equal((await fetch(url + '/map-icons/de_ancient_night.png')).status, 404);
await post('/api/map', { mapId: 'de_dust2;quit' }, 400);
await post('/api/map', { mapId: 'de_ancient_night' }, 400);
const pendingMap = post('/api/map', { mapId: 'de_mirage' });
let changing = false;
for (let i = 0; i < 20; i++) {
  const state = await (await fetch(url + '/api/state')).json();
  if (state.operation.running) {
    changing = true;
    break;
  }
  await new Promise((resolve) => setTimeout(resolve, 10));
}
assert.ok(changing, 'Map transition should hold the operation lock');
await post('/api/refresh', {}, 409);
await post('/api/control/stop', {}, 409);
assert.equal((await pendingMap).currentMap, 'de_mirage');
assert.equal((await (await fetch(url + '/api/state')).json()).currentMap, 'de_mirage');
assert.equal((await post('/api/map', { mapId: 'de_dust2' })).currentMap, 'de_dust2');
const mapCommands = fs
  .readFileSync(path.join(base, 'logs/fixture-maps.jsonl'), 'utf8')
  .trim()
  .split('\n')
  .map((line) => JSON.parse(line).command);
assert.deepEqual(mapCommands, [
  'changelevel de_mirage',
  'exec inspect_server.cfg',
  'changelevel de_dust2',
  'exec inspect_server.cfg',
]);
// These are fixture scripts. Only the isolated database and web service are real.
async function waitForControl(action) {
  for (let i = 0; i < 60; i++) {
    const { operation } = await (await fetch(url + '/api/state')).json();
    if (!operation.running && operation.action === action) {
      assert.equal(operation.error, false, operation.message);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  assert.fail('Control did not finish: ' + action);
}
await post('/api/control/start', { mapId: 'invalid', launchClient: false }, 400);
await post('/api/control/start', { mapId: 'de_nuke', launchClient: false }, 202);
await waitForControl('start');
assert.equal(fs.readFileSync(path.join(base, 'logs/start-map.txt'), 'utf8'), 'de_nuke');
await post('/api/control/stop', {}, 202);
await waitForControl('stop');
assert.equal(fs.readFileSync(path.join(base, 'logs/panel-kept.txt'), 'utf8'), 'ok');
const single = await post('/api/apply', {
  ...picks[0],
  nametag: '蓝色测试',
  stattrak: true,
  stattrakCount: 15,
});
assert.equal(single.refreshed, true);
const state = await (await fetch(url + '/api/state')).json();
const savedItem = state.saved.find((item) => item.def === picks[0].def);
assert.equal(savedItem.nametag, '蓝色测试');
assert.equal(savedItem.stattrakCount, 15);
assert.equal((await post('/api/refresh', {})).refreshed, true);
console.log(
  JSON.stringify({
    freshDatabase: true,
    tables: 6,
    catalog: bootstrap.catalog.length,
    agents: agents.length,
    images: 4,
    previewDownloads,
    cache: true,
    tokenCheck: true,
    originCheck: true,
    groups: true,
    defaultProtected: true,
    rifleAndPistol: true,
    teams: 2,
    skinRows: 8,
    knifeAndGlove: true,
    singleUpdatePerSlot: true,
    maps: 10,
    mapIcons: 10,
    mapSwitch: true,
    mapLock: true,
    mapAllowlist: true,
    gameCommandsSent: false,
  }),
);
