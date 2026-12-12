import mysql from 'mysql2/promise';

const stickerFields = Array.from({ length: 5 }, (_, index) => 'weapon_sticker_' + index);
const fields = [
  'steamid',
  'weapon_team',
  'weapon_defindex',
  'weapon_paint_id',
  'weapon_wear',
  'weapon_seed',
  'weapon_nametag',
  'weapon_stattrak',
  'weapon_stattrak_count',
  ...stickerFields,
];
const saveSkin = `INSERT INTO wp_player_skins (${fields.join(', ')})
  VALUES (${fields.map(() => '?').join(', ')})
  ON DUPLICATE KEY UPDATE ${fields
    .slice(3)
    .map((k) => `${k}=VALUES(${k})`)
    .join(', ')}`;
const savedSkins = `SELECT weapon_defindex AS def, weapon_paint_id AS paint, weapon_seed AS seed,
  weapon_wear AS wear, weapon_nametag AS nametag, weapon_stattrak AS stattrak,
  weapon_stattrak_count AS stattrakCount, ${stickerFields.join(', ')}
  FROM wp_player_skins WHERE steamid=? AND weapon_team=2`;

function decodeSkin(row) {
  const stickers = stickerFields.map((field) => {
    const parts = String(row[field] || '').split(';');
    return { id: Number(parts[0] || 0), wear: Number(parts[4] || 0) };
  });
  return { ...row, stattrak: Boolean(row.stattrak), stickers };
}

export function createEquipmentStore(database, steamId, lookup) {
  const pool = mysql.createPool({ ...database, connectionLimit: 3, connectTimeout: 1500 });

  async function save(connection, value) {
    const item = lookup(value);
    if (item.kind === 'agent') {
      await connection.execute(
        `INSERT INTO wp_player_agents (steamid, agent_ct, agent_t) VALUES (?, ?, ?)
         ON DUPLICATE KEY UPDATE agent_ct=VALUES(agent_ct), agent_t=VALUES(agent_t)`,
        [steamId, item.entity, item.entity],
      );
      return;
    }
    const stickers = value.stickers.map((s) => `${s.id};0;0;0;${s.wear};1;0`);
    for (const team of [2, 3]) {
      await connection.execute(saveSkin, [
        steamId,
        team,
        value.def,
        value.paint,
        value.wear,
        value.seed,
        value.nametag,
        Number(value.stattrak),
        value.stattrakCount,
        ...stickers,
      ]);
      if (item.kind === 'knife') {
        await connection.execute(
          `INSERT INTO wp_player_knife (steamid, weapon_team, knife) VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE knife=VALUES(knife)`,
          [steamId, team, item.entity],
        );
      }
      if (item.kind === 'glove') {
        await connection.execute(
          `INSERT INTO wp_player_gloves (steamid, weapon_team, weapon_defindex) VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE weapon_defindex=VALUES(weapon_defindex)`,
          [steamId, team, value.def],
        );
      }
    }
  }

  async function persist(values) {
    const connection = await pool.getConnection();
    try {
      await connection.beginTransaction();
      for (const value of values) await save(connection, value);
      await connection.commit();
    } catch (error) {
      await connection.rollback();
      throw error;
    } finally {
      connection.release();
    }
  }

  async function list() {
    const [rows] = await pool.execute(savedSkins, [steamId]);
    return rows.map(decodeSkin);
  }
  return { persist, list, close: () => pool.end() };
}
