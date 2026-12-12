import path from 'node:path';
import mysql from 'mysql2/promise';
import { base, readJSON, secretsPath } from './paths.mjs';

const secrets = readJSON(secretsPath);
const config = { host: '127.0.0.1', port: secrets.database.port, user: 'root', connectTimeout: 5000 };
let connection;
let legacy = false;
try {
  connection = await mysql.createConnection({ ...config, password: secrets.rootPassword });
} catch (error) {
  // Original Windows installs configured only root@localhost. TCP uses the distinct loopback account.
  if (error.code !== 'ER_ACCESS_DENIED_ERROR') throw error;
  connection = await mysql.createConnection(config);
  legacy = true;
}
try {
  const [[row]] = await connection.query('SELECT @@datadir AS dir, CURRENT_USER() AS account');
  const expected = path.resolve(base, 'data/mariadb');
  if (path.resolve(row.dir).toLowerCase() !== expected.toLowerCase()) {
    throw new Error('数据库目录与本次部署不符，已取消关闭。');
  }
  if (legacy) {
    if (row.account !== 'root@127.0.0.1' || !secrets.rootPassword)
      throw new Error('旧版数据库账号不匹配。');
    await connection.query("ALTER USER 'root'@'127.0.0.1' IDENTIFIED BY ?", [secrets.rootPassword]);
  }
  await connection.query('SHUTDOWN');
} finally {
  await connection.end().catch(() => {});
}
