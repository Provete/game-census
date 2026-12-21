// Registra os comandos no servidor. Uso (PowerShell):
//   $env:DISCORD_BOT_TOKEN="..."; node register-commands.mjs <APPLICATION_ID> <GUILD_ID>
const [appId, guildId] = process.argv.slice(2);
const token = process.env.DISCORD_BOT_TOKEN;
if (!appId || !guildId || !token) {
  console.error('uso: DISCORD_BOT_TOKEN=... node register-commands.mjs <APPLICATION_ID> <GUILD_ID>');
  process.exit(1);
}
const nome = (description) => ({ type: 3, name: 'nome', description, required: true, autocomplete: true, max_length: 100 });
const commands = [
  {
    name: 'jogo', description: 'Catálogo de jogos do servidor', contexts: [0],
    options: [
      { type: 1, name: 'adicionar', description: 'Cria o post de um jogo no fórum', options: [nome('Nome do jogo (sugere da Steam)')] },
      { type: 1, name: 'quem', description: 'Chama todo mundo que joga esse jogo', options: [nome('Jogo')] },
      { type: 1, name: 'lista', description: 'Os jogos mais jogados do servidor' },
    ],
  },
  {
    name: 'steam', description: 'Vincular a Steam pra contar seus jogos sozinho', contexts: [0],
    options: [
      { type: 1, name: 'vincular', description: 'Liga sua Steam (conectada no Discord) ao contador' },
      { type: 1, name: 'sincronizar', description: 'Atualiza agora em vez de esperar o próximo ciclo' },
      { type: 1, name: 'desvincular', description: 'Tira da contagem tudo que veio da sua Steam' },
    ],
  },
  {
    // só aparece pra quem tem "Gerenciar servidor"
    name: 'censo', description: 'Exceções do censo (jogo single player que entra ou sai)', contexts: [0],
    default_member_permissions: '32',
    options: [
      { type: 1, name: 'liberar', description: 'Força o jogo a entrar no censo', options: [nome('Jogo')] },
      { type: 1, name: 'barrar', description: 'Tira o jogo do censo e apaga o post', options: [nome('Jogo')] },
      { type: 1, name: 'auto', description: 'Volta o jogo pra regra automática', options: [nome('Jogo')] },
      { type: 1, name: 'ranking', description: 'Cria/recria o post do ranking e fixa ele no topo do fórum' },
      { type: 1, name: 'capas', description: 'Busca agora as capas que faltam nos posts (SteamGridDB)' },
      { type: 1, name: 'capa', description: 'Troca a imagem do post (link https direto pra imagem; vazio remove)', options: [nome('Jogo'), { type: 3, name: 'url', description: 'Link da imagem', required: false }] },
    ],
  },
  {
    // "0": escondido de todo mundo menos administradores; o bot ainda confere se é o dono do servidor
    name: 'ciclo', description: 'Roda agora um ciclo do bot (Steam vencida, presença, posts e ranking)', contexts: [0],
    default_member_permissions: '0',
  },
  {
    // só aparece pra quem tem "Gerenciar servidor"
    name: 'painel-steam', description: 'Posta neste canal a mensagem fixa com o botão Vincular Steam', contexts: [0],
    default_member_permissions: '32',
  },
];
const res = await fetch(`https://discord.com/api/v10/applications/${appId}/guilds/${guildId}/commands`, {
  method: 'PUT',
  headers: { Authorization: `Bot ${token}`, 'content-type': 'application/json' },
  body: JSON.stringify(commands),
});
console.log(res.status, res.ok ? (await res.json()).map((c) => '/' + c.name).join(' ') : await res.text());
