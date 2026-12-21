// game-census — censo de quem joga o quê num servidor do Discord
// Cloudflare Worker sem dependências. Recebe interações do Discord por HTTP,
// guarda tudo no D1 e sincroniza a Steam de quem vincular (cron de hora em hora).

const API = 'https://discord.com/api/v10';

// ---------- configuração (vars do wrangler.toml) ----------
const cfg = (env) => ({
  forum: env.FORUM_CHANNEL_ID,
  guild: env.GUILD_ID,
  appId: env.DISCORD_APP_ID,
  minAutoPost: Number(env.MIN_AUTO_POST ?? 2),   // pessoas mínimas pra um jogo detectado ganhar post sozinho
  minSteamHours: Number(env.MIN_STEAM_HOURS ?? 2), // horas mínimas na Steam pra contar como "joga"
  syncEveryHours: Number(env.SYNC_EVERY_HOURS ?? 24),
  botName: env.BOT_NAME || 'game-census',      // nome que aparece na página do vínculo da Steam
  tagSteam: (env.TAG_STEAM || 'steam').toLowerCase(),          // nomes das tags do fórum (criadas à mão no canal)
  tagOutside: (env.TAG_OUTSIDE || 'fora da steam').toLowerCase(),
  tagTop: (env.TAG_TOP || 'top 10').toLowerCase(),
  topN: Number(env.TOP_N ?? 10),                  // quantos jogos do topo do ranking ganham a tag
  // jogos contados por quem é visto jogando no status do Discord (separados por vírgula; vazio desliga)
  presenceGames: String(env.PRESENCE_GAMES ?? '').split(',').map((x) => norm(x)).filter(Boolean),
});

const esc = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Limites do plano grátis: 50 subrequests e 50 queries D1 por invocação.
// Cada invocação carrega um orçamento e para antes de estourar; o que sobrar fica pro cron.
class Budget {
  constructor(fetches = 45, queries = 45) { this.f = fetches; this.q = queries; }
  canFetch(n = 1) { return this.f >= n; }
  canQuery(n = 1) { return this.q >= n; }
  useFetch(n = 1) { if (this.f < n) throw new Error('budget:fetch'); this.f -= n; }
  useQuery(n = 1) { if (this.q < n) throw new Error('budget:query'); this.q -= n; }
}

const now = () => Math.floor(Date.now() / 1000);
const json = (obj, status = 200) =>
  new Response(JSON.stringify(obj), { status, headers: { 'content-type': 'application/json' } });

export function norm(name) {
  return String(name)
    .replace(/[™®©℠]/g, '')            // antes do NFKD, que transforma ™ em "TM"
    .normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

// ---------- D1 ----------
async function q(env, b, sql, ...params) {
  b.useQuery();
  return env.DB.prepare(sql).bind(...params);
}
async function all(env, b, sql, ...params) { return (await (await q(env, b, sql, ...params)).all()).results; }
async function first(env, b, sql, ...params) { return (await q(env, b, sql, ...params)).first(); }
async function run(env, b, sql, ...params) { return (await q(env, b, sql, ...params)).run(); }

// ---------- Discord REST ----------
async function discord(env, b, method, path, body) {
  b.useFetch();
  const res = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bot ${env.DISCORD_BOT_TOKEN}`,
      'content-type': 'application/json',
      'User-Agent': 'DiscordBot (game-census, 1.0)',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { ok: res.ok, status: res.status, data };
}

async function editOriginal(env, b, token, body) {
  b.useFetch();
  await fetch(`${API}/webhooks/${env.DISCORD_APP_ID}/${token}/messages/@original`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// ---------- verificação de assinatura (Ed25519) ----------
const hex = (s) => new Uint8Array(s.match(/.{2}/g).map((h) => parseInt(h, 16)));
let pubKeyCache;
async function verify(env, request, body) {
  const sig = request.headers.get('x-signature-ed25519');
  const ts = request.headers.get('x-signature-timestamp');
  if (!sig || !ts) return false;
  pubKeyCache ??= await crypto.subtle.importKey('raw', hex(env.DISCORD_PUBLIC_KEY), { name: 'Ed25519' }, false, ['verify']);
  return crypto.subtle.verify('Ed25519', pubKeyCache, hex(sig), new TextEncoder().encode(ts + body));
}

// ---------- estado assinado do OAuth (HMAC) ----------
async function hmac(env, msg) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(env.STATE_SECRET), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
  return [...new Uint8Array(sig)].map((x) => x.toString(16).padStart(2, '0')).join('').slice(0, 32);
}
async function makeState(env) { const t = String(now()); return `${t}.${await hmac(env, t)}`; }
async function checkState(env, state) {
  const [t, s] = String(state || '').split('.');
  if (!t || !s || now() - Number(t) > 900) return false;
  return (await hmac(env, t)) === s;
}

// ---------- visual do post ----------
const steamUrl = (appid) => `https://store.steampowered.com/app/${appid}`;
const steamHeader = (appid) => `https://cdn.cloudflare.steamstatic.com/steam/apps/${appid}/header.jpg`;

function render(game, rows) {
  const joga = rows.filter((r) => r.status === 'joga').map((r) => r.user_id);
  const quer = rows.filter((r) => r.status === 'quer').map((r) => r.user_id);
  const names = (ids) => (ids.length ? ids.map((id) => `<@${id}>`).join(' ') : '*ninguém*');
  const embed = {
    title: game.name,
    color: 0x7a1f1f,
    description:
      `**■ Têm (${joga.length})**\n${names(joga)}\n\n` +
      `**◩ Querem (${quer.length})**\n${names(quer)}`,
    footer: { text: `registro #${String(game.id).padStart(4, '0')}` },
    timestamp: new Date().toISOString(),
  };
  if (game.steam_appid) embed.url = steamUrl(game.steam_appid);
  const img = game.image_url || (game.steam_appid ? steamHeader(game.steam_appid) : null);
  if (img) embed.image = { url: img };
  return {
    // O texto aparece na prévia do post na lista do fórum, então o contador fica visível sem abrir.
    content: `■ **${joga.length}** têm · ◩ **${quer.length}** querem`,
    embeds: [embed],
    allowed_mentions: { parse: [] },
    components: [{
      type: 1,
      components: [
        { type: 2, style: 3, custom_id: `j:${game.id}`, label: '■ Tenho' },
        { type: 2, style: 1, custom_id: `q:${game.id}`, label: '◩ Quero' },
        { type: 2, style: 2, custom_id: `x:${game.id}`, label: '□ Sair' },
      ],
    }],
  };
}

async function rowsFor(env, b, gameId) {
  return all(env, b, `SELECT user_id, status FROM entries WHERE game_id = ? AND status != 'fora' ORDER BY updated_at`, gameId);
}

// Cria o post no fórum. A mensagem inicial de um post tem o mesmo id do post.
async function publish(env, b, game, rows) {
  const kind = tagKind(game);
  const tags = kind ? await forumTags(env, b) : null;
  const applied = tagIds(tags, kind);
  const res = await discord(env, b, 'POST', `/channels/${cfg(env).forum}/threads`, {
    name: game.name.slice(0, 100),
    auto_archive_duration: 10080,
    applied_tags: applied,
    message: render(game, rows),
  });
  game.tag_state = tags ? kind : null;
  if (!res.ok) throw new Error(`publicar ${game.name}: ${res.status} ${JSON.stringify(res.data)}`);
  return res.data.id;
}

// ---------- tags do fórum: "steam" x "fora da steam" ----------
// Os IDs das tags vêm do próprio canal (1 chamada por execução, quando precisa).
let tagCache;
async function forumTags(env, b) {
  if (tagCache) return tagCache;
  if (!b.canFetch(2)) return null;
  const r = await discord(env, b, 'GET', `/channels/${cfg(env).forum}`);
  if (!r.ok) return null;
  const byName = new Map((r.data.available_tags ?? []).map((t) => [String(t.name).toLowerCase(), t.id]));
  const c = cfg(env);
  tagCache = { steam: byName.get(c.tagSteam) ?? null, outside: byName.get(c.tagOutside) ?? null, top: byName.get(c.tagTop) ?? null };
  return tagCache;
}
// Estado das tags de um post: 'steam' | 'fora' | '' (ainda não procurado na loja), mais '+top' se estiver no topo do ranking.
const tagKind = (g) => (g.steam_appid ? 'steam' : g.looked_up ? 'fora' : '') + (g.top ? '+top' : '');
const TAG_SQL = `((CASE WHEN steam_appid IS NOT NULL THEN 'steam' WHEN looked_up = 1 THEN 'fora' ELSE '' END) || (CASE WHEN top = 1 THEN '+top' ELSE '' END))`;
const tagIds = (tags, kind) => {
  const [base, top] = String(kind ?? '').split('+');
  const ids = [];
  if (base === 'steam' && tags?.steam) ids.push(tags.steam);
  if (base === 'fora' && tags?.outside) ids.push(tags.outside);
  if (top === 'top' && tags?.top) ids.push(tags.top);
  return ids;
};

// Atualiza o post; desarquiva se precisar; se o post foi apagado, devolve null (republica depois).
async function refresh(env, b, game, rows) {
  const path = `/channels/${game.thread_id}/messages/${game.thread_id}`;
  let res = await discord(env, b, 'PATCH', path, render(game, rows));
  if (res.ok) return game.thread_id;
  if (res.status === 404) return null;
  if (res.data?.code === 50083 && b.canFetch(2)) { // post arquivado
    await discord(env, b, 'PATCH', `/channels/${game.thread_id}`, { archived: false });
    res = await discord(env, b, 'PATCH', path, render(game, rows));
    if (res.ok) return game.thread_id;
  }
  throw new Error(`atualizar ${game.name}: ${res.status} ${JSON.stringify(res.data)}`);
}

// Um ciclo de manutenção dos posts: publica/atualiza, refaz o ranking e acerta as tags.
async function processDirty(env, b) {
  let n = 0;
  try { n += await updatePosts(env, b); } catch (e) { if (!String(e.message).startsWith('budget')) throw e; }
  try { n += await rankingRefresh(env, b); } catch (e) { console.log(String(e)); }
  try { n += await retag(env, b); } catch (e) { console.log(String(e)); }
  return n;
}

// Publica jogos que atingiram o mínimo e atualiza posts marcados como sujos, dentro do orçamento.
async function updatePosts(env, b) {
  if (!b.canQuery(3) || !b.canFetch(1)) return 0;
  const { minAutoPost } = cfg(env);

  // 1) Jogo barrado (só single player sem Metacritic, ou barrado à mão): apaga o post.
  const singles = await all(env, b,
    `SELECT g.id, g.thread_id FROM games g WHERE g.thread_id IS NOT NULL AND ${BLOCKED_SQL} LIMIT ?`, Math.max(0, Math.min(10, b.f - 4)));
  const removed = [];
  for (const g of singles) {
    if (!b.canFetch(1)) break;
    const r = await discord(env, b, 'DELETE', `/channels/${g.thread_id}`);
    if (r.ok || r.status === 404) removed.push(g.id); else console.log(`apagar ${g.id}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  if (removed.length) await run(env, b, `UPDATE games SET thread_id = NULL, dirty = 0 WHERE id IN (SELECT value FROM json_each(?))`, JSON.stringify(removed));

  // 2) Atualiza posts sujos e publica jogos novos, só os já classificados como multiplayer
  //    (ou que não estão na Steam, onde não dá pra checar).
  if (!b.canQuery(3) || !b.canFetch(1)) return removed.length;
  const games = await all(env, b, `
    SELECT g.*, (SELECT COUNT(*) FROM entries e WHERE e.game_id = g.id AND e.status != 'fora') AS n
    FROM games g
    WHERE (g.thread_id IS NOT NULL AND g.dirty = 1)
       OR (g.thread_id IS NULL
           AND ${ALLOWED_SQL}
           AND ((SELECT COUNT(*) FROM entries e WHERE e.game_id = g.id AND e.status != 'fora') >= ?
                -- jogo que alguém pôs no perfil do Discord sempre ganha post; o mínimo vale só pra Steam
             OR EXISTS (SELECT 1 FROM entries e WHERE e.game_id = g.id AND e.status != 'fora' AND e.source IN ('perfil', 'manual'))))
    ORDER BY g.thread_id IS NULL, n DESC
    LIMIT ?`, minAutoPost, Math.max(1, Math.min(40, b.f - 2)));
  if (!games.length) return removed.length;

  const ids = JSON.stringify(games.map((g) => g.id));
  const entries = await all(env, b,
    `SELECT game_id, user_id, status FROM entries WHERE status != 'fora' AND game_id IN (SELECT value FROM json_each(?)) ORDER BY updated_at`, ids);
  const byGame = new Map();
  for (const e of entries) (byGame.get(e.game_id) ?? byGame.set(e.game_id, []).get(e.game_id)).push(e);

  const done = [];
  for (const g of games) {
    if (!b.canFetch(g.thread_id ? 1 : 1) || !b.canQuery(2)) break;
    const rows = byGame.get(g.id) ?? [];
    try {
      const t = g.thread_id ? await refresh(env, b, g, rows) : await publish(env, b, g, rows);
      done.push({ id: g.id, t, k: g.tag_state ?? null });
    } catch (err) {
      if (String(err.message).startsWith('budget')) break;
      console.log(String(err));
    }
  }
  if (done.length) {
    await run(env, b, `
      UPDATE games SET dirty = 0,
        thread_id = (SELECT json_extract(value, '$.t') FROM json_each(?1) WHERE json_extract(value, '$.id') = games.id),
        tag_state = (SELECT json_extract(value, '$.k') FROM json_each(?1) WHERE json_extract(value, '$.id') = games.id)
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`, JSON.stringify(done));
  }
  return removed.length + done.length;
}

// Posts que ainda não têm as tags certas (os antigos, um jogo que acabou de ser achado na Steam,
// ou que entrou/saiu do topo do ranking).
async function retag(env, b) {
  if (!b.canQuery(2) || !b.canFetch(3)) return 0;
  const tags = await forumTags(env, b);
  if (!tags || (!tags.steam && !tags.outside && !tags.top)) return 0;
  const games = await all(env, b, `
    SELECT id, thread_id, steam_appid, looked_up, top, tag_state FROM games
    WHERE thread_id IS NOT NULL AND COALESCE(tag_state, '') != ${TAG_SQL}
    LIMIT ?`, Math.max(0, Math.min(15, b.f - 1)));
  const done = [];
  for (const g of games) {
    if (!b.canFetch(1)) break;
    const kind = tagKind(g);
    // archived:false junto: post arquivado só aceita mudança se for desarquivado na mesma chamada
    const r = await discord(env, b, 'PATCH', `/channels/${g.thread_id}`, { applied_tags: tagIds(tags, kind), archived: false });
    if (r.ok) done.push({ id: g.id, k: kind }); else console.log(`tag ${g.id}: ${r.status} ${JSON.stringify(r.data)}`);
  }
  if (done.length) await run(env, b, `
    UPDATE games SET tag_state = (SELECT json_extract(value, '$.k') FROM json_each(?1) WHERE json_extract(value, '$.id') = games.id)
    WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`, JSON.stringify(done));
  return done.length;
}

// ---------- ranking: post fixado no topo do fórum ----------
// O fórum do Discord só ordena por atividade ou data, então o "sort" vive num post fixado que o bot reescreve.
const RANK_SIZE = 25;
const hash = (str) => { let h = 5381; for (let i = 0; i < str.length; i++) h = (h * 33 + str.charCodeAt(i)) | 0; return String(h >>> 0); };

async function rankingRows(env, b) {
  return all(env, b, `
    SELECT g.id, g.name, g.thread_id, g.steam_appid, g.top,
      COALESCE(SUM(e.status = 'joga'), 0) AS joga, COALESCE(SUM(e.status = 'quer'), 0) AS quer
    FROM games g LEFT JOIN entries e ON e.game_id = g.id
    WHERE g.thread_id IS NOT NULL
    GROUP BY g.id ORDER BY joga DESC, quer DESC, g.name COLLATE NOCASE LIMIT ?`, RANK_SIZE);
}

export function renderRanking(rows, topN) {
  const lines = rows.map((g, i) =>
    `\`${String(i + 1).padStart(2)}\` ${i < topN && g.joga > 0 ? '🔥' : '▫️'} <#${g.thread_id}>${g.steam_appid ? '' : ' ◆'} — ■ ${g.joga} · ◩ ${g.quer}`);
  const lead = rows.filter((g) => g.joga > 0).slice(0, 3).map((g) => `${g.name} (${g.joga})`).join(' · ');
  return {
    content: lead ? `■ mais jogados: ${lead}` : '■ ninguém marcou nada ainda',
    embeds: [{
      title: 'Ranking do censo',
      color: 0x7a1f1f,
      description: lines.join('\n') || '*vazio*',
      footer: { text: `■ têm · ◩ querem · ◆ fora da steam · 🔥 top ${topN} · atualiza sozinho` },
    }],
    allowed_mentions: { parse: [] },
  };
}

// Recalcula o ranking, marca quem está no topo (pra tag) e reescreve o post fixado se algo mudou.
async function rankingRefresh(env, b) {
  if (!b.canQuery(4)) return 0;
  const { topN } = cfg(env);
  const rows = await rankingRows(env, b);
  const top = rows.slice(0, topN).filter((g) => g.joga > 0).map((g) => g.id);
  await run(env, b, `
    UPDATE games SET top = CASE WHEN id IN (SELECT value FROM json_each(?1)) THEN 1 ELSE 0 END
    WHERE top != CASE WHEN id IN (SELECT value FROM json_each(?1)) THEN 1 ELSE 0 END`, JSON.stringify(top));
  const m = Object.fromEntries((await all(env, b, `SELECT key, value FROM meta WHERE key IN ('ranking_thread', 'ranking_hash')`)).map((r) => [r.key, r.value]));
  if (!m.ranking_thread || !b.canFetch(1) || !b.canQuery(1)) return 0;
  const msg = renderRanking(rows, topN);
  const h = hash(JSON.stringify(msg));
  if (h === m.ranking_hash) return 0;
  const t = m.ranking_thread;
  let r = await discord(env, b, 'PATCH', `/channels/${t}/messages/${t}`, msg);
  if (!r.ok && r.data?.code === 50083 && b.canFetch(2)) {
    await discord(env, b, 'PATCH', `/channels/${t}`, { archived: false });
    r = await discord(env, b, 'PATCH', `/channels/${t}/messages/${t}`, msg);
  }
  if (r.status === 404) { await run(env, b, `DELETE FROM meta WHERE key IN ('ranking_thread', 'ranking_hash')`); return 0; }
  if (!r.ok) { console.log(`ranking: ${r.status} ${JSON.stringify(r.data)}`); return 0; }
  await setMeta(env, b, 'ranking_hash', h);
  return 1;
}

async function setMeta(env, b, key, value) {
  await run(env, b, `INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, key, value);
}

// /censo ranking: cria (ou recria) o post do ranking, tira o pin de outro post e fixa o ranking.
async function rankingCreate(env, b) {
  const { forum, guild, topN } = cfg(env);
  const rows = await rankingRows(env, b);
  const msg = renderRanking(rows, topN);
  const old = await first(env, b, `SELECT value FROM meta WHERE key = 'ranking_thread'`);
  let t = null;
  if (old?.value) {
    const r = await discord(env, b, 'PATCH', `/channels/${old.value}/messages/${old.value}`, msg);
    if (r.ok) t = old.value;
  }
  if (!t) {
    const r = await discord(env, b, 'POST', `/channels/${forum}/threads`, { name: '📊 ranking', auto_archive_duration: 10080, message: msg });
    if (!r.ok) throw new Error(`criar ranking: ${r.status} ${JSON.stringify(r.data)}`);
    t = r.data.id;
  }
  // Fórum só aceita um post fixado: desafixa o que estiver lá.
  const act = await discord(env, b, 'GET', `/guilds/${guild}/threads/active`);
  const unpinned = [];
  for (const th of act.ok ? act.data.threads ?? [] : []) {
    if (th.parent_id !== forum || th.id === t || !(th.flags & 2)) continue;
    const r = await discord(env, b, 'PATCH', `/channels/${th.id}`, { flags: th.flags & ~2 });
    if (r.ok) unpinned.push(th.id);
  }
  const pin = await discord(env, b, 'PATCH', `/channels/${t}`, { flags: 2, locked: true, archived: false });
  if (!pin.ok) throw new Error(`fixar ranking: ${pin.status} ${JSON.stringify(pin.data)}`);
  await setMeta(env, b, 'ranking_thread', t);
  await setMeta(env, b, 'ranking_hash', hash(JSON.stringify(msg)));
  return { t, unpinned };
}

// ---------- presença: quem está jogando agora ----------
// O bot não fica conectado ao gateway. No cron ele conecta, pega a lista de quem está online
// (com o "Jogando ..." de cada um) e desconecta. Precisa da Presence Intent ligada no Developer Portal.
async function gatewayPresences(env, timeoutMs = 20000) {
  const res = await fetch('https://gateway.discord.gg/?v=10&encoding=json', { headers: { Upgrade: 'websocket' } });
  const ws = res.webSocket;
  if (!ws) throw new Error(`gateway: ${res.status}`);
  ws.accept();
  return new Promise((resolve, reject) => {
    let seq = null, hb = null, done = false;
    const end = (err, val) => {
      if (done) return; done = true;
      clearInterval(hb); clearTimeout(timer);
      try { ws.close(1000, 'ok'); } catch {}
      err ? reject(err) : resolve(val);
    };
    const timer = setTimeout(() => end(new Error('gateway: sem resposta')), timeoutMs);
    ws.addEventListener('message', (ev) => {
      let p;
      try { p = JSON.parse(typeof ev.data === 'string' ? ev.data : new TextDecoder().decode(ev.data)); } catch { return; }
      if (p.s != null) seq = p.s;
      if (p.op === 10) {
        hb = setInterval(() => { try { ws.send(JSON.stringify({ op: 1, d: seq })); } catch {} }, p.d.heartbeat_interval);
        ws.send(JSON.stringify({ op: 2, d: {
          token: env.DISCORD_BOT_TOKEN,
          intents: (1 << 0) | (1 << 8), // GUILDS + GUILD_PRESENCES
          large_threshold: 250,
          properties: { os: 'linux', browser: 'game-census', device: 'game-census' },
        } }));
      } else if (p.op === 1) ws.send(JSON.stringify({ op: 1, d: seq }));
      else if (p.op === 9) end(new Error('gateway: sessão inválida'));
      else if (p.op === 0 && p.t === 'GUILD_CREATE' && p.d?.id === cfg(env).guild) end(null, p.d.presences ?? []);
    });
    ws.addEventListener('close', (ev) => end(new Error(`gateway: fechou ${ev.code}${ev.code === 4014 ? ' (liga a Presence Intent no Developer Portal)' : ''}`)));
    ws.addEventListener('error', () => end(new Error('gateway: erro na conexão')));
  });
}

// Quem aparece "Jogando <jogo da lista PRESENCE_GAMES>" vira ■ têm (origem 'perfil', igual ao que veio do perfil).
// Não mexe em quem clicou □ Sair nem em marcação manual; só promove ◩ quer → ■ tem.
async function presenceScan(env, b) {
  const words = cfg(env).presenceGames;
  if (!words.length || !b.canFetch(1) || !b.canQuery(2)) return 0;
  b.useFetch();
  let presences;
  try { presences = await gatewayPresences(env); } catch (e) { console.log(String(e)); return 0; }
  const seen = [];
  for (const p of presences) {
    for (const a of p.activities ?? []) {
      if (a.type !== 0 || !p.user?.id) continue;
      const n = norm(a.name);
      const w = words.find((x) => n === x || n.startsWith(x + ' '));
      if (w) seen.push({ n: w, u: p.user.id });
    }
  }
  if (!seen.length) return 0;
  const changed = await all(env, b, `
    INSERT INTO entries (game_id, user_id, status, source, updated_at)
    SELECT g.id, json_extract(v.value, '$.u'), 'joga', 'perfil', ?2
    FROM json_each(?1) v JOIN games g ON g.norm = json_extract(v.value, '$.n')
    WHERE true
    ON CONFLICT (game_id, user_id) DO UPDATE SET status = 'joga', source = 'perfil', updated_at = excluded.updated_at
      WHERE entries.status = 'quer' AND entries.source != 'manual'
    RETURNING game_id`, JSON.stringify(seen), now());
  if (!changed.length) return 0;
  await run(env, b, `UPDATE games SET dirty = 1 WHERE thread_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`,
    JSON.stringify([...new Set(changed.map((c) => c.game_id))]));
  return changed.length;
}

// ---------- multiplayer ou só single player? ----------
// Categorias da loja da Steam que contam como "dá pra jogar junto": online, LAN, co-op, PvP, split screen, MMO.
const MP_IDS = new Set([1, 9, 20, 24, 27, 36, 37, 38, 39, 44, 47, 48, 49]);
const MP_RX = /multi-?player|co-?op|pvp|mmo|split.?screen|remote play together/i;

// Classificação de um jogo da Steam (coluna games.mp):
//   1 = tem multiplayer
//   2 = só single player, mas tem nota no Metacritic (teve imprensa/hype, rende conversa)
//   0 = só single player e sem Metacritic → fica de fora
//  -1 = a loja não respondeu direito → deixa passar
// null = erro/limite, tenta de novo depois
async function steamMultiplayer(appid) {
  try {
    const r = await fetch(`https://store.steampowered.com/api/appdetails?appids=${appid}&filters=categories,metacritic&l=english&cc=BR`);
    if (!r.ok) return null;
    const d = (await r.json())?.[appid];
    if (!d?.success) return -1;
    const cats = d.data?.categories ?? [];
    if (!cats.length) return -1;
    if (cats.some((c) => MP_IDS.has(c.id) || MP_RX.test(c.description ?? ''))) return 1;
    return d.data?.metacritic?.score ? 2 : 0;
  } catch { return null; }
}

// Pode ter post? Exceção manual (override) vence a classificação automática.
const ALLOWED_SQL = `(g.override = 1 OR (g.override IS NULL AND (g.mp IN (1, 2, -1) OR (g.steam_appid IS NULL AND g.looked_up = 1))))`;
const BLOCKED_SQL = `(g.override = 0 OR (g.override IS NULL AND g.mp = 0))`;

// ---------- capas de jogos fora da Steam (SteamGridDB) ----------
// Precisa do segredo SGDB_API_KEY (grátis em steamgriddb.com → Preferences → API). Sem ele, pula.
async function sgdbCover(env, b, name) {
  const H = { headers: { Authorization: `Bearer ${env.SGDB_API_KEY}` } };
  b.useFetch();
  const s = await fetch(`https://www.steamgriddb.com/api/v2/search/autocomplete/${encodeURIComponent(name)}`, H).then((r) => r.json()).catch(() => null);
  const hit = (s?.data ?? []).find((g) => norm(g.name) === norm(name)) ?? s?.data?.[0];
  if (!hit || !b.canFetch(1)) return null;
  b.useFetch();
  const g = await fetch(`https://www.steamgriddb.com/api/v2/grids/game/${hit.id}?dimensions=460x215,920x430&types=static&nsfw=false&humor=false`, H)
    .then((r) => r.json()).catch(() => null);
  return g?.data?.[0]?.url ?? null;
}

// Jogos sem capa (fora da Steam): procura uma no SteamGridDB, uma vez por jogo.
async function covers(env, b, max = 6) {
  if (!env.SGDB_API_KEY || !b.canQuery(2) || !b.canFetch(3)) return 0;
  const pending = await all(env, b, `
    SELECT id, name FROM games
    WHERE steam_appid IS NULL AND looked_up = 1 AND image_url IS NULL AND img_tried = 0
    ORDER BY thread_id IS NULL LIMIT ?`, max);
  const out = [];
  for (const g of pending) {
    if (!b.canFetch(3)) break;
    const url = await sgdbCover(env, b, g.name).catch(() => null);
    out.push({ id: g.id, u: url });
  }
  if (out.length) await run(env, b, `
    UPDATE games SET img_tried = 1,
      image_url = (SELECT json_extract(j.value, '$.u') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = games.id),
      dirty = CASE WHEN thread_id IS NOT NULL AND (SELECT json_extract(j.value, '$.u') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = games.id) IS NOT NULL THEN 1 ELSE dirty END
    WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`, JSON.stringify(out));
  return out.length;
}

// Classifica jogos ainda não checados (acha o appid pelo nome, se precisar, e lê as categorias).
// Quem já tem post vem primeiro, pra limpar o fórum; depois os com mais gente.
async function classify(env, b, max = 12) {
  if (!b.canQuery(2) || !b.canFetch(2)) return 0;
  const pending = await all(env, b, `
    SELECT g.id, g.name, g.norm, g.steam_appid, g.thread_id,
      (SELECT COUNT(*) FROM entries e WHERE e.game_id = g.id AND e.status != 'fora') AS n
    FROM games g
    WHERE (g.steam_appid IS NULL AND g.looked_up = 0) OR (g.steam_appid IS NOT NULL AND g.mp IS NULL)
    ORDER BY g.thread_id IS NULL, n DESC LIMIT ?`, max);
  const out = [];
  for (const g of pending) {
    if (!b.canFetch(3)) break;
    let appid = g.steam_appid, found = false;
    if (!appid) {
      b.useFetch();
      const hit = (await storeSearch(g.name).catch(() => [])).find((x) => norm(x.name) === g.norm);
      if (hit) { appid = hit.id; found = true; }
    }
    let mp = null;
    if (appid) { b.useFetch(); mp = await steamMultiplayer(appid); if (mp === null) { if (!found) continue; } }
    out.push({ id: g.id, a: found ? appid : null, m: mp, d: found && g.thread_id ? 1 : 0 });
  }
  if (out.length) {
    await run(env, b, `
      UPDATE games SET looked_up = 1,
        steam_appid = COALESCE(steam_appid, (
          SELECT json_extract(j.value, '$.a') FROM json_each(?1) j
          WHERE json_extract(j.value, '$.id') = games.id
            AND json_extract(j.value, '$.a') NOT IN (SELECT steam_appid FROM games WHERE steam_appid IS NOT NULL))),
        mp = COALESCE((SELECT json_extract(j.value, '$.m') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = games.id), mp),
        dirty = MAX(dirty, (SELECT json_extract(j.value, '$.d') FROM json_each(?1) j WHERE json_extract(j.value, '$.id') = games.id))
      WHERE id IN (SELECT json_extract(value, '$.id') FROM json_each(?1))`, JSON.stringify(out));
  }
  return out.length;
}

// ---------- Steam ----------
async function steamOwned(env, b, steamId) {
  b.useFetch();
  const u = `https://api.steampowered.com/IPlayerService/GetOwnedGames/v1/?key=${env.STEAM_API_KEY}&steamid=${steamId}&include_appinfo=1&include_played_free_games=1&format=json`;
  const r = await fetch(u);
  if (!r.ok) return null;
  const d = await r.json();
  return d?.response?.games ?? null; // null = biblioteca privada
}
async function steamWishlist(env, b, steamId) {
  b.useFetch();
  const r = await fetch(`https://api.steampowered.com/IWishlistService/GetWishlist/v1/?steamid=${steamId}`);
  if (!r.ok) return [];
  const d = await r.json();
  return (d?.response?.items ?? []).map((i) => i.appid);
}

// "56 jogo(s) com 2h+, 4 multiplayer parado(s) que já têm post e 31 na lista de desejos"
function syncSummary(env, r) {
  const parts = [`${r.count} jogo(s) com ${cfg(env).minSteamHours}h+`];
  if (r.idle) parts.push(`${r.idle} multiplayer parado(s) que já têm post`);
  return `${parts.join(', ')} e ${r.wish} na lista de desejos`;
}

// Sincroniza um vínculo. ~2 fetches e ~6 queries, independente do tamanho da biblioteca.
async function syncUser(env, b, link) {
  const { minSteamHours } = cfg(env);
  const owned = await steamOwned(env, b, link.steam_id);
  if (owned === null) {
    await run(env, b, `UPDATE steam_links SET last_sync = ?, private = 1 WHERE user_id = ?`, now(), link.user_id);
    return { private: true, count: 0 };
  }
  const wish = b.canFetch(3) ? await steamWishlist(env, b, link.steam_id) : [];
  const plays = owned.filter((g) => (g.playtime_forever ?? 0) >= minSteamHours * 60 && g.name);

  // 1) garante que cada jogo jogado exista (sem post até atingir o mínimo)
  const newGames = plays.map((g) => ({ name: g.name, norm: norm(g.name), appid: g.appid }));
  await run(env, b, `
    INSERT INTO games (name, norm, steam_appid, created_at)
    SELECT json_extract(value,'$.name'), json_extract(value,'$.norm'), json_extract(value,'$.appid'), ?2
    FROM json_each(?1) WHERE true
    ON CONFLICT DO NOTHING`, JSON.stringify(newGames), now());
  // jogos que já existiam pelo nome (criados à mão) ganham o appid
  await run(env, b, `
    UPDATE games SET steam_appid = (SELECT json_extract(j.value,'$.appid') FROM json_each(?1) j WHERE json_extract(j.value,'$.norm') = games.norm)
    WHERE steam_appid IS NULL
      AND norm IN (SELECT json_extract(value,'$.norm') FROM json_each(?1))
      AND (SELECT json_extract(j.value,'$.appid') FROM json_each(?1) j WHERE json_extract(j.value,'$.norm') = games.norm)
          NOT IN (SELECT steam_appid FROM games WHERE steam_appid IS NOT NULL)`, JSON.stringify(newGames));

  // 2) calcula o estado desejado de cada jogo vindo da Steam.
  //    Jogo com menos de 2h (nunca aberto, desinstalado) também conta como "tem", mas só se for
  //    multiplayer e já tiver post: assim quem tem o jogo parado aparece, sem a biblioteca inteira
  //    (bundles, brindes) virar post.
  const playSet = new Set(plays.map((g) => g.appid));
  const wishSet = new Set(wish);
  const idle = owned.filter((g) => !playSet.has(g.appid)).map((g) => g.appid);
  const idleSet = new Set(idle);
  const appids = [...new Set([...playSet, ...wishSet, ...idle])];
  const games = appids.length
    ? await all(env, b, `SELECT id, steam_appid, mp, thread_id FROM games WHERE steam_appid IN (SELECT value FROM json_each(?))`, JSON.stringify(appids))
    : [];
  const want = new Map(); // game_id -> status
  let idleCounted = 0;
  for (const g of games) {
    if (playSet.has(g.steam_appid)) want.set(g.id, 'joga');
    else if (idleSet.has(g.steam_appid) && g.mp === 1 && g.thread_id) { want.set(g.id, 'joga'); idleCounted++; }
    else if (wishSet.has(g.steam_appid) && !idleSet.has(g.steam_appid)) want.set(g.id, 'quer');
  }

  const current = await all(env, b, `SELECT game_id, status, source FROM entries WHERE user_id = ?`, link.user_id);
  const cur = new Map(current.map((r) => [r.game_id, r]));
  const upserts = []; const removes = []; const dirty = new Set();
  for (const [gid, status] of want) {
    const c = cur.get(gid);
    if (c && c.source !== 'steam') continue;          // manual / perfil / sair vencem
    if (c && c.status === status) continue;
    upserts.push({ g: gid, s: status }); dirty.add(gid);
  }
  for (const c of current) {
    if (c.source === 'steam' && !want.has(c.game_id)) { removes.push(c.game_id); dirty.add(c.game_id); }
  }

  // 3) grava tudo em uma tacada só
  const stmts = [];
  if (upserts.length) stmts.push(env.DB.prepare(`
    INSERT INTO entries (game_id, user_id, status, source, updated_at)
    SELECT json_extract(value,'$.g'), ?2, json_extract(value,'$.s'), 'steam', ?3 FROM json_each(?1) WHERE true
    ON CONFLICT (game_id, user_id) DO UPDATE SET status = excluded.status, updated_at = excluded.updated_at
    WHERE entries.source = 'steam'`).bind(JSON.stringify(upserts), link.user_id, now()));
  if (removes.length) stmts.push(env.DB.prepare(
    `DELETE FROM entries WHERE user_id = ?2 AND source = 'steam' AND game_id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(removes), link.user_id));
  if (dirty.size) stmts.push(env.DB.prepare(
    `UPDATE games SET dirty = 1 WHERE thread_id IS NOT NULL AND id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify([...dirty])));
  stmts.push(env.DB.prepare(`UPDATE steam_links SET last_sync = ?, private = 0 WHERE user_id = ?`).bind(now(), link.user_id));
  b.useQuery(stmts.length);
  await env.DB.batch(stmts);
  return { private: false, count: plays.length, idle: idleCounted, wish: wish.length };
}

// ---------- comandos ----------
async function storeSearch(term) {
  const r = await fetch(`https://store.steampowered.com/api/storesearch/?term=${encodeURIComponent(term)}&l=portuguese&cc=BR`);
  if (!r.ok) return [];
  const d = await r.json();
  return (d.items ?? []).filter((i) => i.type === 'app').slice(0, 10);
}

function opt(options, name) {
  for (const o of options ?? []) {
    if (o.name === name) return o;
    const inner = opt(o.options, name);
    if (inner) return inner;
  }
  return null;
}

async function autocomplete(env, it) {
  const b = new Budget();
  const sub = it.data.options?.[0]?.name;
  const focused = opt(it.data.options, 'nome');
  const term = String(focused?.value ?? '').trim();
  const choices = [];
  const local = await all(env, b,
    `SELECT id, name FROM games WHERE norm LIKE ? ORDER BY thread_id IS NULL, name LIMIT 10`, `%${norm(term)}%`);
  for (const g of local) choices.push({ name: `${g.name}`.slice(0, 100), value: `g:${g.id}` });
  if ((sub === 'adicionar' || sub === 'liberar') && term.length >= 2) {
    try {
      for (const s of await storeSearch(term)) {
        if (choices.length >= 25) break;
        if (local.some((g) => norm(g.name) === norm(s.name))) continue;
        choices.push({ name: `${s.name} (Steam)`.slice(0, 100), value: `s:${s.id}:${s.name}`.slice(0, 100) });
      }
    } catch {}
    if (term && choices.length < 25 && !choices.some((c) => norm(c.name) === norm(term)))
      choices.push({ name: `"${term}" (sem Steam)`.slice(0, 100), value: `t:${term}`.slice(0, 100) });
  }
  return json({ type: 8, data: { choices: choices.slice(0, 25) } });
}

async function resolveGame(env, b, raw) {
  const v = String(raw ?? '').trim();
  if (v.startsWith('g:')) return { game: await first(env, b, `SELECT * FROM games WHERE id = ?`, Number(v.slice(2))) };
  if (v.startsWith('s:')) {
    const [, appid, ...rest] = v.split(':');
    return { name: rest.join(':'), appid: Number(appid) };
  }
  const name = v.startsWith('t:') ? v.slice(2) : v;
  const game = await first(env, b, `SELECT * FROM games WHERE norm = ?`, norm(name));
  return game ? { game } : { name };
}

async function cmdAdicionar(env, it) {
  const b = new Budget();
  const uid = it.member?.user?.id ?? it.user?.id;
  const r = await resolveGame(env, b, opt(it.data.options, 'nome')?.value);
  let game = r.game;
  if (!game && r.appid) game = await first(env, b, `SELECT * FROM games WHERE steam_appid = ?`, r.appid);
  if (!game && r.name) game = await first(env, b, `SELECT * FROM games WHERE norm = ?`, norm(r.name));
  const solo = (name) => editOriginal(env, b, it.token, { content: `**${name}** é só single player e não tem hype suficiente pra entrar no censo. Se discordar, chama um mod.` });
  if (game?.override === 0 || (game?.override == null && game?.mp === 0)) return solo(game.name);
  if (!game) {
    if (!r.name || !norm(r.name)) return editOriginal(env, b, it.token, { content: 'Nome inválido.' });
    let mp = null;
    if (r.appid) { b.useFetch(); mp = await steamMultiplayer(r.appid); if (mp === 0) return solo(r.name); }
    game = await first(env, b,
      `INSERT INTO games (name, norm, steam_appid, mp, looked_up, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING *`,
      r.name.slice(0, 100), norm(r.name), r.appid ?? null, mp, r.appid ? 1 : 0, uid, now());
  }
  if (game.thread_id) {
    return editOriginal(env, b, it.token, { content: `Esse jogo já tá no censo: <#${game.thread_id}>` });
  }
  const rows = await rowsFor(env, b, game.id);
  const t = await publish(env, b, game, rows);
  await run(env, b, `UPDATE games SET thread_id = ?, dirty = 0, tag_state = ? WHERE id = ?`, t, game.tag_state ?? null, game.id);
  return editOriginal(env, b, it.token, { content: `Registrado no censo: <#${t}>. Aperta ■ Tenho se você tem.` });
}

// /censo liberar | barrar | auto — exceção manual pra quem gerencia o servidor.
async function cmdCenso(env, it) {
  const b = new Budget();
  const perms = BigInt(it.member?.permissions ?? 0);
  if (!(perms & 0x20n) && !(perms & 0x8n)) return editOriginal(env, b, it.token, { content: 'Só quem gerencia o servidor.' });
  const sub = it.data.options?.[0]?.name;
  const uid = it.member?.user?.id ?? it.user?.id;
  if (sub === 'ranking') {
    await rankingRefresh(env, b); // marca o topo antes de montar o post
    const { t, unpinned } = await rankingCreate(env, b);
    await retag(env, b);
    return editOriginal(env, b, it.token, { content:
      `Ranking fixado: <#${t}>.` + (unpinned.length ? ` Desafixei ${unpinned.map((x) => `<#${x}>`).join(' ')}.` : '') });
  }
  if (sub === 'capas') {
    // Roda já o que o ciclo faria aos poucos: acha os jogos na loja, busca capas e atualiza os posts.
    if (!env.SGDB_API_KEY) return editOriginal(env, b, it.token, { content: 'Falta o segredo SGDB_API_KEY (steamgriddb.com → Preferences → API).' });
    await classify(env, b, 6);
    const found = await covers(env, b, 12);
    const updated = await processDirty(env, b);
    const left = (await first(env, b, `
      SELECT COUNT(*) AS n FROM games g
      WHERE g.thread_id IS NOT NULL AND g.image_url IS NULL AND g.steam_appid IS NULL AND (g.img_tried = 0 OR g.looked_up = 0)`)).n;
    return editOriginal(env, b, it.token, { content:
      `Procurei capa pra ${found} jogo(s) e atualizei ${updated} post(s).` +
      (left ? ` Ainda faltam ${left}: roda \`/censo capas\` de novo.` : ' Não falta nenhum.') });
  }
  const r = await resolveGame(env, b, opt(it.data.options, 'nome')?.value);
  let game = r.game;
  if (!game && r.appid) game = await first(env, b, `SELECT * FROM games WHERE steam_appid = ?`, r.appid);
  if (!game && r.name) game = await first(env, b, `SELECT * FROM games WHERE norm = ?`, norm(r.name));
  if (!game) {
    if (sub !== 'liberar' || !r.name) return editOriginal(env, b, it.token, { content: 'Não achei esse jogo.' });
    game = await first(env, b,
      `INSERT INTO games (name, norm, steam_appid, looked_up, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *`,
      r.name.slice(0, 100), norm(r.name), r.appid ?? null, r.appid ? 1 : 0, uid, now());
  }
  if (sub === 'capa') {
    const url = String(opt(it.data.options, 'url')?.value ?? '').trim();
    if (url && !/^https:\/\/\S+$/i.test(url)) return editOriginal(env, b, it.token, { content: 'A capa tem que ser um link https direto pra imagem.' });
    await run(env, b, `UPDATE games SET image_url = ?, img_tried = 1, dirty = CASE WHEN thread_id IS NOT NULL THEN 1 ELSE dirty END WHERE id = ?`, url || null, game.id);
    game.image_url = url || null;
    if (game.thread_id) await refresh(env, b, game, await rowsFor(env, b, game.id));
    await run(env, b, `UPDATE games SET dirty = 0 WHERE id = ?`, game.id);
    return editOriginal(env, b, it.token, { content: url ? `Capa de **${game.name}** trocada.` : `Capa de **${game.name}** removida.` });
  }
  const value = { liberar: 1, barrar: 0, auto: null }[sub];
  await run(env, b, `UPDATE games SET override = ? WHERE id = ?`, value, game.id);
  game.override = value;
  if (sub === 'liberar' && !game.thread_id) {
    const t = await publish(env, b, game, await rowsFor(env, b, game.id));
    await run(env, b, `UPDATE games SET thread_id = ?, dirty = 0, tag_state = ? WHERE id = ?`, t, game.tag_state ?? null, game.id);
    return editOriginal(env, b, it.token, { content: `**${game.name}** liberado: <#${t}>` });
  }
  if (sub === 'barrar' && game.thread_id) {
    await discord(env, b, 'DELETE', `/channels/${game.thread_id}`);
    await run(env, b, `UPDATE games SET thread_id = NULL WHERE id = ?`, game.id);
  }
  const msg = { liberar: 'liberado', barrar: 'barrado, post apagado', auto: 'de volta à regra automática (multiplayer ou Metacritic)' }[sub];
  return editOriginal(env, b, it.token, { content: `**${game.name}** ${msg}.` });
}

async function cmdQuem(env, it) {
  const b = new Budget();
  const uid = it.member?.user?.id ?? it.user?.id;
  const r = await resolveGame(env, b, opt(it.data.options, 'nome')?.value);
  const game = r.game;
  if (!game) return json({ type: 4, data: { flags: 64, content: 'Não achei esse jogo. Usa `/jogo adicionar` primeiro.' } });
  const rows = (await rowsFor(env, b, game.id)).filter((x) => x.status === 'joga' && x.user_id !== uid);
  if (!rows.length) return json({ type: 4, data: { flags: 64, content: `Ninguém além de você joga **${game.name}** por aqui.` } });
  const ids = rows.map((x) => x.user_id);
  const where = game.thread_id ? ` (<#${game.thread_id}>)` : '';
  return json({ type: 4, data: {
    content: `<@${uid}> tá chamando pra **${game.name}**${where}: ${ids.map((i) => `<@${i}>`).join(' ')}`,
    allowed_mentions: { users: ids.slice(0, 100) },
  } });
}

async function cmdLista(env, it) {
  const b = new Budget();
  const top = await all(env, b, `
    SELECT g.name, g.thread_id,
      SUM(e.status = 'joga') AS joga, SUM(e.status = 'quer') AS quer
    FROM games g JOIN entries e ON e.game_id = g.id
    WHERE g.thread_id IS NOT NULL
    GROUP BY g.id ORDER BY joga DESC, quer DESC, g.name LIMIT 25`);
  if (!top.length) return json({ type: 4, data: { flags: 64, content: 'O censo ainda tá vazio.' } });
  const lines = top.map((g, i) => `\`${String(i + 1).padStart(2)}\` <#${g.thread_id}> — ■ ${g.joga} · ◩ ${g.quer}`);
  return json({ type: 4, data: { flags: 64, content: lines.join('\n') } });
}

// Resposta só pra quem pediu, com o link de autorização (vale 15 min). Usada pelo comando e pelo botão fixo.
async function linkReply(env, request) {
  const origin = new URL(request.url).origin;
  const url = `https://discord.com/oauth2/authorize?client_id=${env.DISCORD_APP_ID}&response_type=code` +
    `&redirect_uri=${encodeURIComponent(origin + '/oauth/callback')}&scope=identify%20connections&prompt=none&state=${await makeState(env)}`;
  return json({ type: 4, data: { flags: 64,
    content: 'O bot lê a Steam conectada no seu Discord (Configurações → Conexões) e conta os jogos com 2h ou mais, os multiplayer parados que já têm post no censo e a sua wishlist. Na Steam, "Detalhes de jogos" precisa estar Público. O link vale 15 minutos.',
    components: [{ type: 1, components: [{ type: 2, style: 5, label: 'Vincular Steam', url }] }],
  } });
}

// Mensagem fixa com o botão "Vincular Steam" no canal onde o comando foi usado (só quem gerencia o servidor vê o comando).
function cmdPainelSteam() {
  return json({ type: 4, data: {
    content: '**Vincular Steam** · uma vez só, depois o censo atualiza sozinho todo dia',
    components: [{ type: 1, components: [{ type: 2, style: 1, custom_id: 'steam:link', label: 'Vincular Steam' }] }],
    allowed_mentions: { parse: [] },
  } });
}

async function cmdSteam(env, it, request, ctx) {
  const sub = it.data.options?.[0]?.name;
  const uid = it.member?.user?.id ?? it.user?.id;
  if (sub === 'vincular') return linkReply(env, request);
  if (sub === 'desvincular') {
    const b = new Budget();
    const n = await all(env, b, `SELECT game_id FROM entries WHERE user_id = ? AND source = 'steam'`, uid);
    await env.DB.batch([
      env.DB.prepare(`UPDATE games SET dirty = 1 WHERE thread_id IS NOT NULL AND id IN (SELECT game_id FROM entries WHERE user_id = ? AND source = 'steam')`).bind(uid),
      env.DB.prepare(`DELETE FROM entries WHERE user_id = ? AND source = 'steam'`).bind(uid),
      env.DB.prepare(`DELETE FROM steam_links WHERE user_id = ?`).bind(uid),
    ]);
    b.useQuery(3);
    ctx.waitUntil(processDirty(env, b));
    return json({ type: 4, data: { flags: 64, content: `Desvinculado. ${n.length} jogo(s) vindos da Steam saíram da contagem; o que você marcou à mão ficou.` } });
  }
  if (sub === 'sincronizar') {
    ctx.waitUntil((async () => {
      const b = new Budget();
      const link = await first(env, b, `SELECT * FROM steam_links WHERE user_id = ?`, uid);
      if (!link) return editOriginal(env, b, it.token, { content: 'Você não vinculou a Steam ainda. Usa `/steam vincular`.' });
      const r = await syncUser(env, b, link);
      await processDirty(env, b);
      await editOriginal(env, b, it.token, { content: r.private
        ? 'Sua biblioteca Steam tá privada. Em Steam → Perfil → Privacidade, deixa "Detalhes de jogos" como Público e tenta de novo.'
        : `Sincronizado: ${syncSummary(env, r)}.` });
    })());
    return json({ type: 5, data: { flags: 64 } });
  }
  return json({ type: 4, data: { flags: 64, content: '?' } });
}

// ---------- botões ----------
async function onButton(env, it, ctx, request) {
  if (it.data.custom_id === 'steam:link') return linkReply(env, request);
  const [kind, idStr] = String(it.data.custom_id).split(':');
  const status = { j: 'joga', q: 'quer', x: 'fora' }[kind];
  const gid = Number(idStr);
  const uid = it.member?.user?.id ?? it.user?.id;
  if (!status || !gid) return json({ type: 6 });
  const b = new Budget();
  await run(env, b, `
    INSERT INTO entries (game_id, user_id, status, source, updated_at) VALUES (?, ?, ?, 'manual', ?)
    ON CONFLICT (game_id, user_id) DO UPDATE SET status = excluded.status, source = 'manual', updated_at = excluded.updated_at`,
    gid, uid, status, now());
  const game = await first(env, b, `SELECT * FROM games WHERE id = ?`, gid);
  if (!game) return json({ type: 6 });
  const rows = await rowsFor(env, b, gid);
  ctx.waitUntil((async () => { const b2 = new Budget(10, 12); await rankingRefresh(env, b2); await retag(env, b2); })()
    .catch((e) => console.log(String(e))));

  // Post arquivado: responde já e desarquiva/edita por fora.
  if (it.channel?.thread_metadata?.archived) {
    ctx.waitUntil(refresh(env, b, game, rows).catch((e) => console.log(String(e))));
    return json({ type: 6 });
  }
  return json({ type: 7, data: render(game, rows) });
}

// ---------- OAuth (vincular Steam) ----------
const page = (env, title, body, status = 200) => new Response(
  `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${title}</title>
<body style="background:#0d0d0d;color:#d8d2c4;font:16px/1.5 ui-monospace,Consolas,monospace;max-width:560px;margin:12vh auto;padding:0 20px">
<p style="color:#7a1f1f;letter-spacing:.2em">☣ ${esc(cfg(env).botName).toUpperCase()}</p><h2 style="font-weight:400">${title}</h2><p>${body}</p>`,
  { status, headers: { 'content-type': 'text/html; charset=utf-8' } });

async function oauthCallback(env, url, ctx) {
  const code = url.searchParams.get('code');
  if (!code || !(await checkState(env, url.searchParams.get('state'))))
    return page(env, 'Link expirado', 'Roda <code>/steam vincular</code> de novo no servidor.', 400);
  const b = new Budget();
  b.useFetch();
  const tok = await fetch(`${API}/oauth2/token`, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      client_id: env.DISCORD_APP_ID, client_secret: env.DISCORD_CLIENT_SECRET,
      grant_type: 'authorization_code', code, redirect_uri: url.origin + '/oauth/callback',
    }),
  }).then((r) => r.json());
  if (!tok.access_token) return page(env, 'Não deu', 'O Discord recusou a autorização. Tenta de novo.', 400);
  const auth = { headers: { Authorization: `Bearer ${tok.access_token}` } };
  b.useFetch(2);
  const [me, conns] = await Promise.all([
    fetch(`${API}/users/@me`, auth).then((r) => r.json()),
    fetch(`${API}/users/@me/connections`, auth).then((r) => r.json()),
  ]);
  const member = await discord(env, b, 'GET', `/guilds/${cfg(env).guild}/members/${me.id}`);
  if (!member.ok) return page(env, 'Fora do servidor', 'Essa conta não está no servidor.', 403);
  const steam = Array.isArray(conns) ? conns.find((c) => c.type === 'steam') : null;
  if (!steam) return page(env, 'Nenhuma Steam conectada',
    'Conecta a Steam no Discord (Configurações → Conexões → Steam) e roda <code>/steam vincular</code> de novo.');

  await run(env, b, `
    INSERT INTO steam_links (user_id, steam_id, steam_name, linked_at) VALUES (?, ?, ?, ?)
    ON CONFLICT (user_id) DO UPDATE SET steam_id = excluded.steam_id, steam_name = excluded.steam_name`,
    me.id, steam.id, steam.name, now());
  const r = await syncUser(env, b, { user_id: me.id, steam_id: steam.id });
  ctx.waitUntil(processDirty(env, b).catch((e) => console.log(String(e))));
  if (r.private) return page(env, 'Steam vinculada, mas fechada',
    `Vinculei <b>${esc(steam.name)}</b>, mas a biblioteca está privada. Na Steam: Perfil → Editar perfil → Privacidade → "Detalhes de jogos" em Público. Depois roda <code>/steam sincronizar</code>.`);
  return page(env, 'Steam vinculada',
    `<b>${esc(steam.name)}</b>: ${esc(syncSummary(env, r))}. Os posts do fórum atualizam em alguns minutos. Pode fechar esta aba.`);
}

// ---------- entrada ----------
// /ciclo: roda um ciclo na hora. Só o dono do servidor (conferido na API, não só pela permissão do comando).
async function cmdCiclo(env, it) {
  const b = new Budget(2, 0);
  const uid = it.member?.user?.id ?? it.user?.id;
  const g = await discord(env, b, 'GET', `/guilds/${cfg(env).guild}`);
  if (!g.ok || g.data.owner_id !== uid) return editOriginal(env, b, it.token, { content: 'Só o dono do servidor.' });
  const r = await runCycle(env);
  // Lista de quem vinculou a Steam (menção sem notificar ninguém).
  const links = await all(env, new Budget(0, 1), `SELECT user_id, steam_name, private FROM steam_links ORDER BY linked_at`);
  const list = links.map((l) => `<@${l.user_id}> (${l.steam_name ?? '?'})${l.private ? ' ⚠ biblioteca privada' : ''}`).join(' · ');
  const text =
    `Ciclo rodado: ${r.synced} Steam sincronizada(s), ${r.seen} marcação(ões) por presença, ${r.posts} post(s) mexido(s).` +
    (r.left ? ` Ainda faltam ${r.left} Steam: roda \`/ciclo\` de novo.` : '') +
    `\n**Steam vinculada (${links.length}):** ${list || 'ninguém ainda'}`;
  return editOriginal(env, b, it.token, { content: text.slice(0, 2000), allowed_mentions: { parse: [] } });
}

// Um ciclo completo (o mesmo do cron). Devolve um resumo pro /censo ciclo.
async function runCycle(env) {
  const b = new Budget();
  const due = await all(env, b,
    `SELECT * FROM steam_links WHERE last_sync < ? ORDER BY last_sync LIMIT 3`,
    now() - cfg(env).syncEveryHours * 3600);
  let synced = 0;
  for (const link of due) {
    if (!b.canFetch(4) || !b.canQuery(8)) break;
    try { await syncUser(env, b, link); synced++; } catch (e) { console.log(String(e)); }
  }
  let seen = 0;
  try { seen = await presenceScan(env, b); } catch (e) { console.log(String(e)); }
  try { await classify(env, b); } catch (e) { console.log(String(e)); }
  try { await covers(env, b); } catch (e) { console.log(String(e)); }
  const posts = await processDirty(env, b);
  let left = null;
  if (b.canQuery(1)) left = (await first(env, b, `SELECT COUNT(*) AS n FROM steam_links WHERE last_sync < ?`, now() - cfg(env).syncEveryHours * 3600)).n;
  return { synced, seen, posts, left };
}

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    if (request.method === 'GET' && url.pathname === '/oauth/callback') return oauthCallback(env, url, ctx);
    if (request.method !== 'POST' || url.pathname !== '/') return new Response('symbolic machine', { status: 200 });

    const body = await request.text();
    if (!(await verify(env, request, body))) return new Response('bad signature', { status: 401 });
    const it = JSON.parse(body);

    if (it.type === 1) return json({ type: 1 });
    if (it.guild_id && it.guild_id !== cfg(env).guild) return json({ type: 4, data: { flags: 64, content: 'Esse bot só funciona no servidor dele.' } });
    if (it.type === 4) return autocomplete(env, it);
    if (it.type === 3) return onButton(env, it, ctx, request);
    if (it.type === 2) {
      const name = it.data.name;
      const sub = it.data.options?.[0]?.name;
      if (name === 'jogo' && sub === 'adicionar') {
        ctx.waitUntil(cmdAdicionar(env, it).catch(async (e) => {
          console.log(String(e));
          await editOriginal(env, new Budget(), it.token, { content: `Falhou: ${String(e.message).slice(0, 300)}` });
        }));
        return json({ type: 5, data: { flags: 64 } });
      }
      if (name === 'jogo' && sub === 'quem') return cmdQuem(env, it);
      if (name === 'censo') {
        ctx.waitUntil(cmdCenso(env, it).catch(async (e) => {
          console.log(String(e));
          await editOriginal(env, new Budget(), it.token, { content: `Falhou: ${String(e.message).slice(0, 300)}` });
        }));
        return json({ type: 5, data: { flags: 64 } });
      }
      if (name === 'ciclo') {
        ctx.waitUntil(cmdCiclo(env, it).catch(async (e) => {
          console.log(String(e));
          await editOriginal(env, new Budget(), it.token, { content: `Falhou: ${String(e.message).slice(0, 300)}` });
        }));
        return json({ type: 5, data: { flags: 64 } });
      }
      if (name === 'jogo' && sub === 'lista') return cmdLista(env, it);
      if (name === 'steam') return cmdSteam(env, it, request, ctx);
      if (name === 'painel-steam') return cmdPainelSteam();
    }
    return json({ type: 4, data: { flags: 64, content: 'Comando desconhecido.' } });
  },

  // A cada ciclo (15 min): vê quem está jogando (presença), sincroniza até 3 vínculos vencidos e atualiza/publica posts e o ranking.
  async scheduled(event, env, ctx) {
    await runCycle(env);
  },
};
