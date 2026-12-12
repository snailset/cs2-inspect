import { setTimeout as delay } from 'node:timers/promises';
import { readJSON, secretsPath } from './paths.mjs';
import { rcon } from './rcon.mjs';

const { rconPassword } = readJSON(secretsPath);
const deadline = Date.now() + 85000;
let ready = false;
while (Date.now() < deadline) {
  try {
    const status = await rcon('status', rconPassword);
    if (/loaded spawngroup/.test(status)) {
      ready = true;
      break;
    }
  } catch (error) {
    if (error.message.includes('验证失败')) throw error;
  }
  await delay(700);
}
if (!ready) {
  console.error('本地地图未在规定时间内就绪。');
  process.exitCode = 1;
}
