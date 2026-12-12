import path from 'node:path';
import { spawn } from 'node:child_process';
import { base, settings } from './paths.mjs';
import { requireMap, DEFAULT_MAP } from './maps.mjs';

const powershell = path.join(
  process.env.SystemRoot || 'C:/Windows',
  'System32/WindowsPowerShell/v1.0/powershell.exe',
);

function runService(action, mapId, launchClient) {
  const start = action === 'start';
  const script = start ? 'Start-From-Panel.ps1' : 'Stop-Services.ps1';
  const args = start ? ['-Map', mapId] : ['-KeepPanel'];
  if (start && !launchClient) args.push('-ServicesOnly');
  return new Promise((resolve, reject) => {
    const child = spawn(
      powershell,
      ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(base, 'scripts', script), ...args],
      {
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, TEMP: settings.tempRoot, TMP: settings.tempRoot },
      },
    );
    let stderr = '';
    child.stdout.resume();
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk) => {
      stderr = (stderr + chunk).slice(-1200);
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('启停超时，请查看本地日志'));
    }, 150000);
    child.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    // A detached service may inherit handles. The launcher exit determines completion.
    child.once('exit', (code) => {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
      if (code === 0) resolve();
      else reject(new Error(stderr.trim() || '本地脚本退出码 ' + code));
    });
  });
}

export function createControls(mapsPath, game) {
  let operation = { running: false, action: '', message: '', error: false };
  let applying = false;

  function checkIdle() {
    if (operation.running || applying)
      throw Object.assign(new Error('操作进行中，请稍候'), { status: 409 });
  }

  async function exclusiveApply(action) {
    checkIdle();
    applying = true;
    try {
      return await action();
    } finally {
      applying = false;
    }
  }

  function control(action, { mapId = DEFAULT_MAP, launchClient = true } = {}) {
    checkIdle();
    const start = action === 'start';
    if (start) requireMap(mapId, mapsPath);
    operation = {
      running: true,
      action,
      message: start ? '正在启动本地检视…' : '正在停止检视服务…',
      error: false,
    };
    runService(action, mapId, launchClient !== false).then(
      () => {
        const message = start ? '检视服务已启动。' : '检视服务已停止，控制台仍可使用。';
        operation = { running: false, action, message, error: false };
      },
      (error) => {
        console.error(new Date().toISOString(), action, error.message);
        operation = { running: false, action, message: error.message, error: true };
      },
    );
    return { ok: true, operation };
  }

  async function changeMap(mapId) {
    checkIdle();
    requireMap(mapId, mapsPath);
    operation = { running: true, action: 'map', message: '正在切换地图…', error: false };
    try {
      const result = await game.switchMap(mapId);
      operation = { running: false, action: 'map', message: '', error: false };
      return result;
    } catch (error) {
      operation = { running: false, action: 'map', message: error.message, error: true };
      throw error;
    }
  }
  return {
    exclusiveApply,
    control,
    changeMap,
    get operation() {
      return operation;
    },
  };
}
