// Teste local: D1 falso em cima do SQLite do Node, fetch falso pra Discord e Steam.
import { DatabaseSync } from 'node:sqlite';
import { readFileSync } from 'node:fs';
import { webcrypto as wc } from 'node:crypto';
import worker from '../src/index.js';

const db = new DatabaseSync(':memory:');
db.exec(readFileSync(new URL('../schema.sql', import.meta.url), 'utf8'));
const wrap = (sql) => ({
  _p: [],
  bind(...p) { this._p = p; return this; },
  async all() { return { results: db.prepare(sql).all(...this._p) }; },
  async first() { return db.prepare(sql).get(...this._p) ?? null; },
  async run() { db.prepare(sql).run(...this._p); return { success: true }; },
});
const DB = { prepare: (sql) => wrap(sql), async batch(st) { for (const s of st) await s.run(); return []; } };

const kp = await wc.subtle.generateKey({ name: 'Ed25519' }, true, ['sign', 'verify']);
const pub = Buffer.from(await wc.subtle.exportKey('raw', kp.publicKey)).toString('hex');
const env = {
  DB, DISCORD_PUBLIC_KEY: pub, DISCORD_APP_ID: 'APP', DISCORD_BOT_TOKEN: 'tok', DISCORD_CLIENT_SECRET: 'sec',
  STEAM_API_KEY: 'k', STATE_SECRET: 's3cret', SGDB_API_KEY: 'sg', FORUM_CHANNEL_ID: 'FORUM', GUILD_ID: 'G',
  MIN_AUTO_POST: '2', MIN_STEAM_HOURS: '2', PRESENCE_GAMES: 'Minecraft', TOP_N: '3',
};

// ---- gateway falso (WebSocket) ----
globalThis.presences = [];
class FakeWS {
  constructor() { this.l = {}; this.sent = []; }
  addEventListener(t, f) { (this.l[t] ??= []).push(f); }
  emit(t, ev) { for (const f of this.l[t] ?? []) f(ev); }
  accept() { setTimeout(() => this.emit('message', { data: JSON.stringify({ op: 10, d: { heartbeat_interval: 41250 } }) }), 0); }
  send(x) {
    const p = JSON.parse(x); this.sent.push(p);
    if (p.op === 2) {
      globalThis.identify = p.d;
      setTimeout(() => this.emit('message', { data: JSON.stringify({ op: 0, s: 1, t: 'READY', d: {} }) }), 0);
      setTimeout(() => this.emit('message', { data: JSON.stringify({ op: 0, s: 2, t: 'GUILD_CREATE', d: { id: 'G', presences: globalThis.presences } }) }), 1);
    }
  }
  close() { this.closed = true; }
}

// ---- fetch falso ----
export const calls = [];
let threadSeq = 1000;
const steamLib = {
  '7656A': [{ appid: 570, name: 'Dota 2', playtime_forever: 9000 }, { appid: 1, name: 'Jogo Nunca Aberto', playtime_forever: 0 },
            { appid: 413150, name: 'Stardew Valley', playtime_forever: 600 }],
  '7656C': [{ appid: 570, name: 'Dota 2', playtime_forever: 0 }, { appid: 413150, name: 'Stardew Valley', playtime_forever: 0 },
            { appid: 999, name: 'AdVenture Capitalist', playtime_forever: 0 }],
  '7656B': [{ appid: 570, name: 'Dota 2', playtime_forever: 300 }, { appid: 413150, name: 'Stardew Valley', playtime_forever: 100 }],
};
globalThis.fetch = async (url, init = {}) => {
  url = String(url); calls.push(`${init.method ?? 'GET'} ${url.replace(/key=[^&]+/, 'key=…')}`);
  const ok = (d) => new Response(JSON.stringify(d), { status: 200 });
  if (url.startsWith('https://gateway.discord.gg')) { globalThis.gatewayHits = (globalThis.gatewayHits ?? 0) + 1; return { status: 101, webSocket: new FakeWS() }; }
  if (url.endsWith('/guilds/G/threads/active')) return ok({ threads: [{ id: 'T-PIN', parent_id: 'FORUM', flags: 2 }, { id: 'T-OUT', parent_id: 'OUTRO', flags: 2 }] });
  if (url.includes('/threads') && init.method === 'POST') {
    const body = JSON.parse(init.body); globalThis.lastPost = body; return ok({ id: String(threadSeq++), name: body.name });
  }
  if (url.includes('/webhooks/')) { globalThis.lastFollowup = JSON.parse(init.body); return ok({}); }
  if (url.includes('/messages/') && init.method === 'PATCH') { globalThis.lastPatch = JSON.parse(init.body); return ok({}); }
  if (url.includes('GetOwnedGames')) { const sid = new URL(url).searchParams.get('steamid'); return ok({ response: steamLib[sid] ? { games: steamLib[sid] } : {} }); }
  if (url.includes('GetWishlist')) return ok({ response: { items: [{ appid: 1086940 }, { appid: 570 }] } });
  if (url.endsWith('/channels/FORUM') && (init.method ?? 'GET') === 'GET') return ok({ id: 'FORUM', available_tags: [{ id: 'TG-S', name: 'Steam' }, { id: 'TG-F', name: 'fora da steam' }, { id: 'TG-T', name: 'top 10' }] });
  if (init.method === 'PATCH' && /\/channels\/[^/]+$/.test(url)) { globalThis.retagged = (globalThis.retagged ?? []).concat({ id: url.split('/').pop(), ...JSON.parse(init.body) }); return ok({}); }
  if (url.includes('steamgriddb.com/api/v2/search')) return ok({ success: true, data: [{ id: 42, name: decodeURIComponent(url.split('/').pop()) }] });
  if (url.includes('steamgriddb.com/api/v2/grids')) return ok({ success: true, data: [{ url: 'https://cdn2.steamgriddb.com/grid/capa.png' }] });
  if (url.includes('appdetails')) {
    const id = Number(new URL(url).searchParams.get('appids'));
    const cats = { 570: [{ id: 1, description: 'Multi-player' }], 413150: [{ id: 2, description: 'Single-player' }, { id: 9, description: 'Co-op' }],
      1086940: [{ id: 2, description: 'Single-player' }, { id: 38, description: 'Online Co-op' }], 999: [{ id: 2, description: 'Single-player' }, { id: 22, description: 'Steam Achievements' }],
      367520: [{ id: 2, description: 'Single-player' }] }[id];
    const meta = id === 367520 ? { score: 87 } : undefined;
    return ok({ [id]: cats ? { success: true, data: { categories: cats, metacritic: meta } } : { success: false } });
  }
  if (init.method === 'DELETE' && url.includes('/channels/')) { globalThis.deleted = (globalThis.deleted ?? []).concat(url.split('/').pop()); return new Response(null, { status: 204 }); }
  if (url.includes('storesearch')) return ok({ items: [{ type: 'app', id: 1086940, name: "Baldur's Gate 3" }] });
  if (url.includes('/oauth2/token')) return ok({ access_token: 'at' });
  if (url.endsWith('/users/@me')) return ok({ id: globalThis.oauthUser });
  if (url.endsWith('/users/@me/connections')) return ok([{ type: 'steam', id: globalThis.oauthSteam, name: 'hawker' }]);
  if (url.includes('/guilds/G/members/')) return ok({});
  if (url.endsWith('/guilds/G')) return ok({ id: 'G', owner_id: 'DONO' });
  return new Response('{}', { status: 404 });
};

// ---- helpers ----
const pending = [];
const ctx = { waitUntil: (p) => pending.push(p) };
export const flush = async () => { while (pending.length) await pending.shift(); };
export async function send(it) {
  const body = JSON.stringify({ guild_id: 'G', token: 'itok', ...it });
  const ts = String(Math.floor(Date.now() / 1000));
  const sig = Buffer.from(await wc.subtle.sign('Ed25519', kp.privateKey, new TextEncoder().encode(ts + body))).toString('hex');
  const res = await worker.fetch(new Request('https://bot.example.workers.dev/', {
    method: 'POST', body, headers: { 'x-signature-ed25519': sig, 'x-signature-timestamp': ts },
  }), env, ctx);
  const text = await res.text();
  try { return { status: res.status, ...JSON.parse(text) }; } catch { return { status: res.status, text }; }
}
export const get = (path) => worker.fetch(new Request('https://bot.example.workers.dev' + path), env, ctx);
export const cron = () => worker.scheduled({}, env, ctx);
export { db, env };
