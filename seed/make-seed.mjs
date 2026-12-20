// Converte seed/perfis.json (contagem feita pelos perfis) em seed/seed.sql.
// Uso: node seed/make-seed.mjs  →  npx wrangler d1 execute symbolic-machine --remote --file seed/seed.sql
import { readFileSync, writeFileSync } from 'node:fs';
import { norm } from '../src/index.js';

const { members } = JSON.parse(readFileSync(new URL('./perfis.json', import.meta.url), 'utf8'));
const esc = (s) => `'${String(s).replace(/'/g, "''")}'`;
const now = Math.floor(Date.now() / 1000);
const games = new Map(); // norm -> name
const entries = [];
for (const m of members) {
  if (!m.user_id) { console.warn('sem user_id, pulado:', m.username); continue; }
  const add = (name, status) => {
    const n = norm(name); if (!n) return;
    if (!games.has(n)) games.set(n, name);
    entries.push([n, m.user_id, status]);
  };
  for (const g of m.wants ?? []) add(g, 'quer');
  for (const g of m.plays ?? []) add(g, 'joga'); // "joga" vence "quer" se aparecer nos dois
}
const sql = ['-- gerado por make-seed.mjs'];
for (const [n, name] of games) sql.push(`INSERT INTO games (name, norm, created_at) VALUES (${esc(name)}, ${esc(n)}, ${now}) ON CONFLICT DO NOTHING;`);
for (const [n, uid, status] of entries) sql.push(
  `INSERT INTO entries (game_id, user_id, status, source, updated_at) SELECT id, ${esc(uid)}, ${esc(status)}, 'perfil', ${now} FROM games WHERE norm = ${esc(n)} ` +
  `ON CONFLICT (game_id, user_id) DO UPDATE SET status = excluded.status WHERE entries.source = 'perfil';`);
writeFileSync(new URL('./seed.sql', import.meta.url), sql.join('\n') + '\n');
console.log(`${games.size} jogos, ${entries.length} marcações → seed/seed.sql`);
