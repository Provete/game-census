import assert from 'node:assert/strict';
import { send, flush, get, cron, db, calls } from './harness.mjs';

const member = (id) => ({ member: { user: { id } } });
const cmd = (name, sub, nome, uid) => ({ type: 2, ...member(uid), data: { name, options: [{ name: sub, type: 1, options: nome == null ? [] : [{ name: 'nome', value: nome, focused: true }] }] } });

// assinatura inválida
{
  const { default: w } = await import('../src/index.js');
  const r = await w.fetch(new Request('https://x/', { method: 'POST', body: '{}', headers: { 'x-signature-ed25519': '00'.repeat(64), 'x-signature-timestamp': '1' } }), (await import('./harness.mjs')).env, { waitUntil() {} });
  assert.equal(r.status, 401); console.log('✓ assinatura inválida recusada');
}
assert.equal((await send({ type: 1 })).type, 1); console.log('✓ PING');

// autocomplete
let ac = await send({ type: 4, ...member('U1'), data: { name: 'jogo', options: [{ name: 'adicionar', type: 1, options: [{ name: 'nome', value: 'baldur', focused: true }] }] } });
console.log('  autocomplete:', ac.data.choices.map((c) => c.name).join(' | '));
assert.ok(ac.data.choices.some((c) => c.value.startsWith('s:1086940')));

// /jogo adicionar via Steam
let r = await send(cmd('jogo', 'adicionar', "s:1086940:Baldur's Gate 3", 'U1'));
assert.equal(r.type, 5); await flush();
assert.match(globalThis.lastFollowup.content, /Registrado no censo/);
assert.equal(globalThis.lastPost.name, "Baldur's Gate 3");
assert.match(globalThis.lastPost.message.embeds[0].image.url, /1086940/);
console.log('✓ /jogo adicionar (Steam) criou post:', globalThis.lastFollowup.content);

// texto livre (jogo fora da Steam) + duplicata
await send(cmd('jogo', 'adicionar', 't:League of Legends', 'U1')); await flush();
await send(cmd('jogo', 'adicionar', 'league of legends™', 'U2')); await flush();
assert.match(globalThis.lastFollowup.content, /já tá no censo/); console.log('✓ duplicata aponta pro post existente');

// botões
const bg = db.prepare(`SELECT id, thread_id FROM games WHERE norm = 'baldur s gate 3'`).get();
r = await send({ type: 3, ...member('U1'), channel: { id: bg.thread_id }, data: { custom_id: `j:${bg.id}` } });
assert.equal(r.type, 7); assert.match(r.data.content, /■ \*\*1\*\* têm/);
r = await send({ type: 3, ...member('U2'), channel: { id: bg.thread_id }, data: { custom_id: `q:${bg.id}` } });
assert.match(r.data.content, /◩ \*\*1\*\* querem/);
r = await send({ type: 3, ...member('U1'), channel: { id: bg.thread_id }, data: { custom_id: `x:${bg.id}` } });
assert.match(r.data.content, /■ \*\*0\*\* têm/);
console.log('✓ botões Jogo / Quero comprar / Sair →', r.data.content);
r = await send({ type: 3, ...member('U3'), channel: { id: bg.thread_id, thread_metadata: { archived: true } }, data: { custom_id: `j:${bg.id}` } });
assert.equal(r.type, 6); await flush(); assert.match(globalThis.lastPatch.content, /■ \*\*1\*\*/); console.log('✓ post arquivado: atualiza por fora');

// OAuth Steam: U1 e U2
const link = await send({ type: 2, ...member('U1'), data: { name: 'steam', options: [{ name: 'vincular', type: 1 }] } });
const url = new URL(link.data.components[0].components[0].url);
const state = url.searchParams.get('state');
assert.equal(url.searchParams.get('redirect_uri'), 'https://bot.example.workers.dev/oauth/callback');
assert.equal((await get('/oauth/callback?code=c&state=999.bad')).status, 400); console.log('✓ state forjado recusado');
globalThis.oauthUser = 'U1'; globalThis.oauthSteam = '7656A';
let html = await (await get(`/oauth/callback?code=c&state=${state}`)).text(); await flush();
console.log('  U1:', html.match(/<b>.*$/m)[0].replace(/<[^>]+>/g, ''));
globalThis.oauthUser = 'U2'; globalThis.oauthSteam = '7656B';
await get(`/oauth/callback?code=c&state=${state}`); await flush();

await cron(); await flush(); await cron(); await flush(); // classifica e publica o que veio da Steam
const tally = () => db.prepare(`
  SELECT g.name, g.thread_id IS NOT NULL AS post,
    group_concat(CASE WHEN e.status='joga' THEN e.user_id||'('||e.source||')' END) joga,
    group_concat(CASE WHEN e.status='quer' THEN e.user_id||'('||e.source||')' END) quer,
    group_concat(CASE WHEN e.status='fora' THEN e.user_id END) fora
  FROM games g LEFT JOIN entries e ON e.game_id=g.id GROUP BY g.id ORDER BY g.id`).all();
console.table(tally());
const t = Object.fromEntries(tally().map((x) => [x.name, x]));
assert.equal(t['Dota 2'].post, 1, 'Dota tem 2 pessoas → publica sozinho');
assert.equal(t['Stardew Valley'].joga, 'U1(steam)', 'U2 tem 1h40 → não conta');
assert.equal(t['Stardew Valley'].post, 0, '1 pessoa só via Steam → sem post');
assert.ok(!t['Jogo Nunca Aberto'], '0h não cria jogo');
assert.equal(t["Baldur's Gate 3"].fora, 'U1', 'Sair manual não é sobrescrito pela wishlist');
assert.match(t["Baldur's Gate 3"].quer, /U2\(manual\)/);
console.log('✓ sincronização Steam: limiar de horas, mínimo de 2 pra publicar, manual vence');

// U2 sai da Steam do Dota → desvincular remove só o que veio da Steam
await send({ type: 2, ...member('U2'), data: { name: 'steam', options: [{ name: 'desvincular', type: 1 }] } }); await flush();
assert.equal(db.prepare(`SELECT COUNT(*) n FROM entries WHERE user_id='U2' AND source='steam'`).get().n, 0);
assert.equal(db.prepare(`SELECT COUNT(*) n FROM entries WHERE user_id='U2' AND source='manual'`).get().n, 1);
console.log('✓ /steam desvincular remove só o que veio da Steam');

// /jogo quem
const dota = db.prepare(`SELECT id FROM games WHERE norm='dota 2'`).get();
r = await send(cmd('jogo', 'quem', `g:${dota.id}`, 'U9'));
console.log('  /jogo quem:', r.data.content, r.data.allowed_mentions);
assert.deepEqual(r.data.allowed_mentions.users, ['U1']);
r = await send(cmd('jogo', 'lista', null, 'U9')); console.log('  /jogo lista:\n' + r.data.content);

// cron com vínculo vencido
db.prepare(`UPDATE steam_links SET last_sync = 0`).run();
calls.length = 0; await cron(); await flush();
console.log('✓ cron rodou,', calls.length, 'requisições externas');
// painel + botão fixo
r = await send({ type: 2, ...member('U1'), data: { name: 'painel-steam' } });
assert.equal(r.data.components[0].components[0].custom_id, 'steam:link');
r = await send({ type: 3, ...member('U7'), data: { custom_id: 'steam:link' } });
assert.equal(r.data.flags, 64); assert.match(r.data.components[0].components[0].url, /oauth2\/authorize/);
console.log('✓ /painel-steam posta o botão; clicar devolve o link só pra quem clicou');
// filtro de multiplayer
r = await send(cmd('jogo', 'adicionar', 's:999:AdVenture Capitalist', 'U1')); await flush();
assert.match(globalThis.lastFollowup.content, /só single player/);
assert.equal(db.prepare(`SELECT COUNT(*) n FROM games WHERE steam_appid = 999`).get().n, 0);
console.log('✓ /jogo adicionar recusa jogo só single player:', globalThis.lastFollowup.content);
db.prepare(`INSERT INTO games (name, norm, steam_appid, thread_id, created_at) VALUES ('Solo Velho', 'solo velho', 999, 'T-SOLO', 0)`).run();
globalThis.deleted = []; await cron(); await flush(); await cron(); await flush();
assert.ok(globalThis.deleted.includes('T-SOLO'), 'post de jogo single player foi apagado');
assert.equal(db.prepare(`SELECT thread_id FROM games WHERE norm = 'solo velho'`).get().thread_id, null);
console.log('✓ post já publicado de jogo só single player é apagado no ciclo');
// single player com Metacritic entra
r = await send(cmd('jogo', 'adicionar', 's:367520:Hollow Knight', 'U1')); await flush();
assert.match(globalThis.lastFollowup.content, /censo/); assert.ok(!/single player/.test(globalThis.lastFollowup.content));
console.log('✓ single player com Metacritic entra:', globalThis.lastFollowup.content);
// /censo liberar e barrar
const adm = { member: { user: { id: 'ADM' }, permissions: String(0x20) } };
const censo = (sub, nome, who = adm) => ({ type: 2, ...who, data: { name: 'censo', options: [{ name: sub, type: 1, options: [{ name: 'nome', value: nome }] }] } });
await send(censo('liberar', 's:999:AdVenture Capitalist')); await flush();
assert.match(globalThis.lastFollowup.content, /liberado/);
const adv = db.prepare(`SELECT * FROM games WHERE steam_appid = 999`).get();
assert.equal(adv.override, 1); assert.ok(adv.thread_id);
await cron(); await flush(); assert.ok(db.prepare(`SELECT thread_id FROM games WHERE id = ?`).get(adv.id).thread_id, 'liberado não é apagado pelo ciclo');
await send(censo('barrar', `g:${adv.id}`)); await flush();
assert.equal(db.prepare(`SELECT thread_id, override FROM games WHERE id = ?`).get(adv.id).override, 0);
assert.equal(db.prepare(`SELECT thread_id FROM games WHERE id = ?`).get(adv.id).thread_id, null);
await send(censo('liberar', `g:${adv.id}`, member('U5'))); await flush();
assert.match(globalThis.lastFollowup.content, /Só quem gerencia/);
console.log('✓ /censo liberar e barrar funcionam e só pra quem gerencia o servidor');
// tags
const tagOf = (norm) => db.prepare(`SELECT tag_state FROM games WHERE norm = ?`).get(norm)?.tag_state;
for (let i = 0; i < 6; i++) { await cron(); await flush(); }
assert.equal(tagOf('baldur s gate 3'), 'steam'); assert.equal(tagOf('league of legends'), 'fora');
assert.ok(globalThis.lastPost.applied_tags !== undefined);
console.log('✓ tags: BG3 →', tagOf('baldur s gate 3'), '| LoL →', tagOf('league of legends'), '| retags:', (globalThis.retagged ?? []).length);
// capas fora da Steam
for (let i = 0; i < 4; i++) { await cron(); await flush(); }
const lol = db.prepare(`SELECT * FROM games WHERE norm = 'league of legends'`).get();
assert.equal(lol.image_url, 'https://cdn2.steamgriddb.com/grid/capa.png');
assert.equal(globalThis.lastPatch.embeds[0].image.url !== undefined, true);
await send({ type: 2, member: { user: { id: 'ADM' }, permissions: '32' }, data: { name: 'censo', options: [{ name: 'capa', type: 1, options: [{ name: 'nome', value: `g:${lol.id}` }, { name: 'url', value: 'https://exemplo.com/lol.png' }] }] } }); await flush();
assert.equal(db.prepare(`SELECT image_url FROM games WHERE id = ?`).get(lol.id).image_url, 'https://exemplo.com/lol.png');
console.log('✓ capas: SteamGridDB pros jogos fora da Steam e /censo capa pra trocar');
console.log('\nTUDO OK');

// seed dos perfis + cron publica quem tem 2+ e busca capa
const { readFileSync } = await import('node:fs');
db.exec(readFileSync(new URL('../seed/seed.sql', import.meta.url), 'utf8'));
calls.length = 0; await cron(); await flush();
const pub = db.prepare(`SELECT name, steam_appid FROM games WHERE thread_id IS NOT NULL ORDER BY id`).all();
console.log(`✓ seed: ${pub.length} posts no total depois do cron, ${calls.filter(c=>c.startsWith('POST')).length} criados agora`);
calls.length = 0; for (let i = 0; i < 10; i++) { await cron(); await flush(); }
const ghpc = db.prepare(`SELECT thread_id FROM games WHERE norm = 'gunner heat pc'`).get();
const sv = db.prepare(`SELECT thread_id FROM games WHERE norm = 'stardew valley'`).get();
assert.ok(ghpc.thread_id, 'GHPC (perfil, 1 pessoa) ganha post'); assert.ok(!sv.thread_id, 'Stardew (só Steam, 1 pessoa) continua sem post');
console.log('✓ jogo de perfil com 1 pessoa publica; jogo só da Steam com 1 pessoa não');
