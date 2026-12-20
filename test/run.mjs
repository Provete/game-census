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
assert.equal(t['Stardew Valley'].post, 0, '1 pessoa só → sem post');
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
console.log('\nTUDO OK');

// seed dos perfis + cron publica quem tem 2+ e busca capa
const { readFileSync } = await import('node:fs');
db.exec(readFileSync(new URL('../seed/seed.sql', import.meta.url), 'utf8'));
calls.length = 0; await cron(); await flush();
const pub = db.prepare(`SELECT name, steam_appid FROM games WHERE thread_id IS NOT NULL ORDER BY id`).all();
console.log(`✓ seed: ${pub.length} posts no total depois do cron, ${calls.filter(c=>c.startsWith('POST')).length} criados agora`);
