import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { base } from './paths.mjs';
import { MAPS } from './maps.mjs';

const web = path.join(base, 'web');
const files = new Map([
  ['/', 'index.html'],
  ['/style.css', 'style.css'],
  ...['app', 'api-client', 'map-picker', 'editor', 'library', 'outfits'].map((name) => [
    '/' + name + '.js',
    name + '.js',
  ]),
  ...MAPS.map((map) => [map.icon, 'map-icons/' + map.id + '.png']),
]);
const types = {
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.html': 'text/html; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.png': 'image/png',
};

export function json(response, code, data) {
  response.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  response.end(JSON.stringify(data));
}

export async function readInput(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 32768) throw Object.assign(new Error('数据过大'), { status: 413 });
    chunks.push(chunk);
  }
  // A TCP chunk can end in the middle of a Chinese character.
  let value;
  try {
    value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  } catch {
    throw new Error('请求内容不是有效的 JSON');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('请求内容应为对象');
  return value;
}

export async function serveFile(url, response, previews) {
  let file;
  const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' };
  const image = /^\/images\/(\d{1,5})\/(\d{1,6})\.png$/.exec(url.pathname);
  if (image) {
    try {
      const preview = await previews.get(Number(image[1]), Number(image[2]), {
        retry: url.searchParams.get('retry') === '1',
      });
      file = preview.file;
      headers['X-Preview-Cache'] = preview.cached ? 'hit' : 'miss';
    } catch (error) {
      return json(response, error.status || 502, { error: '图片暂时无法加载，请稍后重试' });
    }
  } else if (url.pathname === '/help') {
    file = path.join(base, '使用说明.md');
  } else if (files.has(url.pathname)) {
    file = path.join(web, files.get(url.pathname));
    if (file.endsWith('.png')) headers['Cache-Control'] = 'public, max-age=86400';
    headers['Content-Security-Policy'] =
      "default-src 'self'; style-src 'self'; script-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'self'; form-action 'self'";
  } else {
    return json(response, 404, { error: '找不到页面' });
  }
  if (response.destroyed) return;
  const handle = await fs.promises.open(file, 'r').catch(() => null);
  if (!handle) return json(response, 404, { error: '本地文件缺失，请检查安装目录' });
  try {
    const stat = await handle.stat();
    response.writeHead(200, {
      ...headers,
      'Content-Type': types[path.extname(file)],
      'Content-Length': stat.size,
    });
    await pipeline(handle.createReadStream({ autoClose: false }), response);
  } finally {
    await handle.close();
  }
}
