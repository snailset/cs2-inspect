import path from 'node:path';
import { readJSON } from './paths.mjs';

function finish(row, kind) {
  const [title, ...parts] = row.paint_name.split('|');
  return {
    def: Number(row.weapon_defindex),
    paint: Number(row.paint),
    entity: row.weapon_name || '',
    name: row.paint_name,
    kind,
    group: title.replace(/[（(]★[）)]|★/g, '').trim(),
    skinName: parts.join('|').trim() || '原版',
    image: row.image || '',
  };
}

function agent(row) {
  const match = /\/agent-(\d+)\.png$/.exec(row.image);
  const team = Number(row.team);
  if (!match || ![2, 3].includes(team)) throw new Error('探员目录格式异常');
  return {
    kind: 'agent',
    def: Number(match[1]),
    paint: 0,
    group: '探员',
    name: row.agent_name,
    skinName: row.agent_name,
    team,
    entity: row.model,
    image: row.image,
  };
}

function number(value, min, max, message, integer = false) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !value.trim()))
    throw new Error(message);
  const n = Number(value);
  if (!Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n)))
    throw new Error(message);
  return n;
}

export function loadCatalog(directory) {
  const read = (name) => readJSON(path.join(directory, name + '_zh-CN.json'));
  const items = [
    ...read('skins').map((row) => finish(row, Number(row.weapon_defindex) >= 500 ? 'knife' : 'weapon')),
    ...read('gloves')
      .filter((row) => Number(row.weapon_defindex) > 0)
      .map((row) => finish(row, 'glove')),
    ...read('agents')
      .filter((row) => row.model && row.model !== 'null')
      .map(agent),
  ];
  const browserItems = items.map(({ image, ...item }) => ({
    ...item,
    preview: `/images/${item.def}/${item.paint}.png`,
  }));
  const stickers = read('stickers').map((row) => ({ id: Number(row.id), name: row.name }));
  const stickerIds = new Set([0, ...stickers.map((s) => s.id)]);
  const byItem = new Map(items.map((item) => [`${item.def}:${item.paint}`, item]));
  const lookup = ({ def, paint }) => byItem.get(`${def}:${paint}`);

  function validate(input) {
    const invalid = '请选择列表中的有效饰品';
    const def = number(input.def, 1, 99999, invalid, true);
    const paint = number(input.paint, 0, 999999, invalid, true);
    const item = lookup({ def, paint });
    if (!item) throw new Error(invalid);
    if (item.kind === 'agent') return { def, paint };

    const slots = Array.from({ length: 5 }, (_, index) => {
      const sticker = input.stickers?.[index] || {};
      const id = number(sticker.id ?? 0, 0, Number.MAX_SAFE_INTEGER, '贴纸编号无效', true);
      if (!stickerIds.has(id)) throw new Error('贴纸编号无效');
      return { id, wear: number(sticker.wear ?? 0, 0, 1, '贴纸磨损须为 0–1') };
    });
    return {
      def,
      paint,
      seed: number(input.seed, 0, 1000, '模板编号须为 0–1000 的整数', true),
      wear: number(input.wear, 0, 1, '磨损须为 0–1'),
      nametag: [...String(input.nametag ?? '')].slice(0, 32).join(''),
      stattrak: Boolean(input.stattrak),
      stattrakCount: number(input.stattrakCount ?? 0, 0, 2147483647, '计数值无效', true),
      stickers: slots,
    };
  }
  return { items, browserItems, stickers, lookup, validate };
}
