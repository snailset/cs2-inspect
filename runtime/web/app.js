import { createApi } from './api-client.js';
import { createEditor } from './editor.js';
import { createLibrary } from './library.js';
import { createMapPicker } from './map-picker.js';
import { createOutfits } from './outfits.js';

const $ = id => document.getElementById(id);
const api = createApi();

function notice(text, type = '') {
  $('notice').textContent = text;
  $('notice').className = type;
}

function controlNotice(text, error = false) {
  $('controlnotice').textContent = text;
  $('controlnotice').className = error ? 'error' : '';
}

function createControls(maps) {
  const picker = createMapPicker(maps);
  const names = new Map(maps.map(map => [map.id, map.name]));
  let state = null;
  let polling = false;
  let pending = false;
  let outfits;
  let localError = '';

  function sync() {
    const online = !!state;
    const running = pending || !!state?.operation.running;
    const locked = running || !online;
    $('start').disabled = locked || !picker.available;
    $('stop').disabled = locked || (!state?.server && !state?.database);
    $('apply').disabled = locked || !state?.database;
    $('refresh').disabled = locked || !state?.server;
    picker.sync({ busy: locked, server: state?.server, currentMap: state?.currentMap });
    outfits?.sync({ online, running, database: state?.database });
  }

  function showHealth() {
    sync();
    $('health').className = state?.server ? 'status ok' : 'status';
    $('servicehint').textContent = state ? '' : '请重新打开部署目录中的“打开检视控制台.cmd”。';
    if (!state) {
      $('health').textContent = '○ 控制台后台未连接';
      return;
    }
    const map = names.get(state.currentMap);
    const status = state.connected
      ? '● 已连接本机检视服'
      : state.server
        ? '● 检视服务已启动'
        : '○ 检视服务未启动';
    $('health').textContent = map ? status + ' · ' + map : status;
    const { operation } = state;
    if (operation.running) localError = '';
    controlNotice(
      localError || (operation.running || operation.error ? operation.message : ''),
      !!localError || operation.error,
    );
  }

  // Never let a poll started before a command overwrite the result of that command.
  let generation = 0;
  async function health() {
    const request = ++generation;
    try {
      const result = await api('/api/state');
      if (request !== generation) return;
      state = result;
    } catch {
      if (request !== generation) return;
      state = null;
    }
    showHealth();
  }

  async function execute(path, data) {
    if (pending || state?.operation.running) throw new Error('操作进行中，请稍候');
    pending = true;
    generation++;
    sync();
    try {
      return await api(path, data);
    } finally {
      await health();
      pending = false;
      sync();
    }
  }

  async function control(path, message, data) {
    localError = '';
    controlNotice(message);
    try {
      await execute(path, data);
    } catch (error) {
      localError = error.message;
      controlNotice(localError, true);
    }
  }

  $('start').onclick = () => control('/api/control/start', '正在启动，请稍候…', { mapId: picker.value });
  $('stop').onclick = () => control('/api/control/stop', '正在停止检视服务…', {});
  $('changemap').onclick = () => control('/api/map', '正在切换地图…', { mapId: picker.value });

  function start(groups) {
    outfits = groups;
    sync();
    setInterval(async () => {
      if (polling || pending) return;
      polling = true;
      try {
        await health();
      } finally {
        polling = false;
      }
    }, 2500);
  }

  return {
    start,
    health,
    execute,
    saved: item => state?.saved.find(row => row.def === item.def && row.paint === item.paint),
  };
}

function bindEditor(editor, controls) {
  $('form').onsubmit = async event => {
    event.preventDefault();
    if ($('apply').disabled) return;
    try {
      const data = editor.values();
      notice('正在应用饰品…');
      const result = await controls.execute('/api/apply', data);
      const focused = ['selected', 'preserved'].includes(result.applied?.focus);
      notice(result.refreshed && focused ? '已应用' : result.notice, result.refreshed ? 'success' : '');
    } catch (error) {
      notice(error.message, 'error');
    }
  };
  $('refresh').onclick = async () => {
    try {
      const result = await controls.execute('/api/refresh', {});
      notice(result.refreshed ? '已刷新' : result.notice, result.refreshed ? 'success' : '');
    } catch (error) {
      notice(error.message, 'error');
    }
  };
}

$('copy').onclick = async () => {
  try {
    await navigator.clipboard.writeText('connect 127.0.0.1:27015');
    $('copy').textContent = '已复制';
    setTimeout(() => {
      $('copy').textContent = '复制连接指令';
    }, 1800);
  } catch {
    notice('请手动复制页面上的连接指令');
  }
};

async function boot() {
  const [{ catalog, stickers, maps }, { groups }] = await Promise.all([
    api('/api/bootstrap'),
    api('/api/groups'),
  ]);
  if (!catalog.length) throw new Error('本地饰品库为空，请检查部署文件。');
  const controls = createControls(maps);
  await controls.health();
  const editor = createEditor(stickers);
  let outfits;
  const library = createLibrary({
    catalog,
    editor,
    saved: controls.saved,
    notice,
    enterGroups: () => outfits.refresh(),
    removeItem: id => outfits.removeItem(id),
  });
  outfits = createOutfits({
    api,
    groups,
    library,
    editor,
    notice,
    applyGroup: groupId => controls.execute('/api/groups/apply', { groupId }),
  });
  bindEditor(editor, controls);
  controls.start(outfits);
}

boot().catch(error => {
  $('health').textContent = '○ 控制台加载失败';
  $('selected').textContent = '无法加载饰品';
  controlNotice(error.message, true);
});
