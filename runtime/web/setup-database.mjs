import fs from 'node:fs';
import path from 'node:path';
import net from 'node:net';
import crypto from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { spawn, spawnSync } from 'node:child_process';
import mysql from 'mysql2/promise';
import { base, settings, databasePort, secretsPath, readJSON } from './paths.mjs';

const dbHome = path.join(base, 'tools/mariadb-11.4.13-winx64');
const data = path.join(base, 'data/mariadb');
const ini = path.join(base, 'data/mariadb.ini');
const host = '127.0.0.1';
const env = { ...process.env, TEMP: settings.tempRoot, TMP: settings.tempRoot };
const unix = (value) => value.replaceAll('\\', '/');
const random = () => crypto.randomBytes(24).toString('hex');

async function prepare() {
  const probe = net.createServer();
  probe.listen(databasePort, host);
  await once(probe, 'listening');
  await new Promise((resolve) => probe.close(resolve));
  fs.mkdirSync(data, { recursive: true });
  fs.mkdirSync(settings.tempRoot, { recursive: true });
  const existing = fs.existsSync(path.join(data, 'mysql'));
  if (!fs.existsSync(secretsPath)) {
    if (existing) throw new Error('已有数据库但缺少 secrets.json，请从备份恢复原凭据。');
    const secrets = {
      database: {
        host,
        port: databasePort,
        user: 'inspect',
        password: random(),
        database: 'cs2inspect',
      },
      rootPassword: random(),
      rconPassword: random(),
      webToken: random(),
    };
    fs.writeFileSync(secretsPath, JSON.stringify(secrets, null, 2), { flag: 'wx' });
  }
  const secrets = readJSON(secretsPath);
  if (secrets.database.port !== databasePort || secrets.database.host !== host) {
    throw new Error('数据库地址与本次安装配置不一致。');
  }
  fs.writeFileSync(
    ini,
    `[mariadbd]
basedir="${unix(dbHome)}"
datadir="${unix(data)}"
bind-address=${host}
port=${databasePort}
skip-name-resolve
innodb-buffer-pool-size=64M
max-connections=20
character-set-server=utf8mb4
collation-server=utf8mb4_unicode_ci
log-error="${unix(path.join(base, 'logs/mariadb-error.log'))}"
tmpdir="${unix(settings.tempRoot)}"
`,
  );
  if (!existing) {
    const result = spawnSync(
      path.join(dbHome, 'bin/mariadb-install-db.exe'),
      ['--datadir=' + data, '--port=' + databasePort],
      { env, windowsHide: true, encoding: 'utf8' },
    );
    fs.writeFileSync(
      path.join(base, 'logs/database-init.log'),
      (result.stdout || '') + (result.stderr || ''),
    );
    if (result.error || result.status !== 0)
      throw new Error('MariaDB 初始化失败，请检查 logs/database-init.log');
  }
  return secrets;
}

async function connectRoot(child, secrets) {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (child.exitCode !== null || !child.pid)
      throw new Error('MariaDB 启动失败，请检查 logs/database-setup.log');
    for (const password of [secrets.rootPassword, '']) {
      try {
        return await mysql.createConnection({
          host,
          port: databasePort,
          user: 'root',
          password,
          connectTimeout: 1000,
        });
      } catch (error) {
        if (!['ECONNREFUSED', 'ETIMEDOUT', 'ER_ACCESS_DENIED_ERROR'].includes(error.code)) throw error;
      }
    }
    await delay(500);
  }
  throw new Error('无法连接本次安装的 MariaDB，请检查日志。');
}

const secrets = await prepare();
const log = fs.openSync(path.join(base, 'logs/database-setup.log'), 'a');
const child = spawn(path.join(dbHome, 'bin/mariadbd.exe'), ['--defaults-file=' + ini], {
  cwd: dbHome,
  env,
  windowsHide: true,
  stdio: ['ignore', log, log],
});
fs.closeSync(log);
child.on('error', (error) => console.error(error.message));
let root;
let ownDatabase = false;
try {
  root = await connectRoot(child, secrets);
  const [[row]] = await root.query('SELECT @@datadir AS dir');
  ownDatabase = path.resolve(row.dir).toLowerCase() === path.resolve(data).toLowerCase();
  if (!ownDatabase) throw new Error('连接到其他数据库目录，已停止初始化。');
  await root.query("ALTER USER 'root'@'localhost' IDENTIFIED BY ?", [secrets.rootPassword]);
  await root.query("ALTER USER IF EXISTS 'root'@'127.0.0.1' IDENTIFIED BY ?", [secrets.rootPassword]);
  await root.query("ALTER USER IF EXISTS 'root'@'::1' IDENTIFIED BY ?", [secrets.rootPassword]);
  await root.query('CREATE DATABASE IF NOT EXISTS cs2inspect CHARACTER SET utf8mb4');
  await root.query("CREATE USER IF NOT EXISTS 'inspect'@'127.0.0.1' IDENTIFIED BY ?", [
    secrets.database.password,
  ]);
  await root.query("ALTER USER 'inspect'@'127.0.0.1' IDENTIFIED BY ?", [secrets.database.password]);
  await root.query("GRANT ALL PRIVILEGES ON cs2inspect.* TO 'inspect'@'127.0.0.1'");
  const connection = await mysql.createConnection({ ...secrets.database, multipleStatements: true });
  try {
    await connection.query(fs.readFileSync(new URL('schema.sql', import.meta.url), 'utf8'));
  } finally {
    await connection.end();
  }
} finally {
  if (root) {
    try {
      if (ownDatabase) await root.query('SHUTDOWN');
    } finally {
      await root.end().catch(() => {});
    }
  }
  if (child.pid && child.exitCode === null) {
    const exited = once(child, 'exit');
    if (!ownDatabase) child.kill();
    await Promise.race([exited, delay(15000, null, { ref: false })]);
    if (child.exitCode === null && child.signalCode === null) {
      child.unref();
      throw new Error('初始化实例尚未正常退出，请查看数据库日志。');
    }
  }
}
console.log('MariaDB schema initialized. Setup instance stopped.');
