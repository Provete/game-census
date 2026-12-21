# game-census

Bot de Discord que mantém um **censo de quem joga o quê** no servidor: um canal fórum com um post por jogo, um contador de quem tem e de quem quer, e botões para cada pessoa se marcar. Quem vincular a Steam é contado sozinho.

Roda de graça no **Cloudflare Workers**, com banco **D1**. Não precisa de PC ligado nem de servidor: o bot recebe as interações do Discord por HTTP e só "acorda" quando alguém clica ou usa um comando, além de um ciclo a cada 15 minutos.

## Como funciona

- **Um post por jogo** no fórum. A prévia na lista já mostra o contador (`■ 5 têm · ◩ 2 querem`), e dentro do post ficam os nomes e a capa da Steam.
- **Botões** em cada post: **■ Tenho**, **◩ Quero** e **□ Sair**. O que a pessoa marca à mão sempre vence a sincronização automática.
- **Capas**: jogos da Steam usam a capa da loja. Para os de fora da Steam, o bot procura uma no [SteamGridDB](https://www.steamgriddb.com) se você cadastrar o segredo opcional `SGDB_API_KEY` (grátis em *Preferences → API*). Dá para trocar qualquer capa com `/censo capa`.
- **Tags do fórum**: cada post recebe a tag **steam** ou **fora da steam**, para filtrar no canal. Crie as duas tags no fórum com esses nomes (ou mude em `TAG_STEAM` e `TAG_OUTSIDE`); o bot acha os IDs sozinho e marca também os posts antigos.
- **Ranking fixado**: o fórum do Discord só ordena por atividade ou data, então o bot mantém um post **📊 ranking** fixado no topo, com os 25 jogos mais jogados (■ têm, ◩ querem, ◆ fora da Steam) e link para cada post. Ele se reescreve sozinho quando algum contador muda. Os 10 primeiros (`TOP_N`) ganham a tag **top 10**, para filtrar. Crie a tag com esse nome (ou mude em `TAG_TOP`) e rode `/censo ranking` uma vez para criar e fixar o post; ele tira o pin de outro post do fórum, porque o Discord só deixa um.
- **Presença (jogos fora da Steam)**: para os jogos de `PRESENCE_GAMES` (padrão: nenhum; aqui, `Minecraft`), o bot olha a cada 15 minutos quem aparece "Jogando ..." no status do Discord e conta essa pessoa como ■ tem. Ele conecta no gateway, lê a lista de quem está online e desconecta; não fica ligado. Precisa da **Presence Intent** ligada em *Bot → Privileged Gateway Intents* no Developer Portal (sem pedido de acesso abaixo de 10.000 usuários). Quem clicou □ Sair no post nunca é recontado, e a pessoa precisa estar com a atividade visível no Discord.
- **Steam**: cada pessoa autoriza uma vez (OAuth do Discord com o escopo `connections`). O bot descobre a conta Steam conectada, conta os jogos com 2h ou mais e põe a wishlist em "quer". Jogo multiplayer com menos de 2h (nunca aberto, desinstalado) também conta como "tem", mas só se já tiver post, para a biblioteca inteira não virar post. A Steam não informa o que está instalado; o bot vê a biblioteca e as horas. Depois disso, ressincroniza sozinho uma vez por dia. O perfil Steam precisa estar com os detalhes de jogos públicos.
- **Só jogos que dá para jogar junto ou que rendem conversa.** O bot consulta cada jogo na loja da Steam. Entra se tiver alguma categoria de multiplayer (online, LAN, co-op, PvP, split screen, MMO) ou, sendo só single player, se tiver nota no Metacritic, sinal de que teve imprensa e hype. Single player sem Metacritic não ganha post, e se já tiver um, o post é apagado. Jogos fora da Steam (LoL, Minecraft, Roblox) passam, porque não dá para checar. Para os casos que a regra errar, existe o `/censo`.
- **Quando um jogo ganha post:**
  - jogo criado com `/jogo adicionar`: sempre;
  - jogo vindo da contagem inicial (seed): sempre;
  - jogo vindo só da Steam: quando 2 pessoas ou mais têm ou querem (`MIN_AUTO_POST`). Sem isso, cada vínculo despejaria a biblioteca inteira da pessoa no fórum.

### Comandos

| Comando | O que faz |
|---|---|
| `/jogo adicionar <nome>` | Cria o post do jogo. O autocomplete sugere jogos da Steam e aceita jogos de fora dela. Se o jogo já existe, aponta para o post. |
| `/jogo quem <nome>` | Marca todo mundo que tem o jogo, para chamar para jogar. |
| `/jogo lista` | Os 25 jogos com mais gente. |
| `/ciclo` | Roda na hora o que o ciclo de 15 minutos faria (útil depois de zerar as sincronizações). Só o dono do servidor: o comando fica escondido de quem não é administrador e o bot confere o dono antes de rodar. A resposta lista quem vinculou a Steam (e quem está com a biblioteca privada). |
| `/steam vincular` | Manda o link de autorização (só para quem pediu). |
| `/steam sincronizar` | Atualiza a sua Steam agora. |
| `/steam desvincular` | Tira da contagem tudo que veio da sua Steam. O que você marcou à mão fica. |
| `/censo liberar\|barrar\|auto <nome>` e `/censo capa <nome> [url]`, `/censo capas`, `/censo ranking` | Exceção manual: força um jogo a entrar, tira e apaga o post, volta para a regra automática, ou troca a capa. `/censo capas` busca agora as capas que faltam. `/censo ranking` cria e fixa o post do ranking. Só aparece para quem pode gerenciar o servidor. |
| `/painel-steam` | Posta no canal uma mensagem fixa com o botão "Vincular Steam". Só aparece para quem pode gerenciar o servidor. |

## Instalação

Precisa do **Node.js** e de uma conta grátis no **Cloudflare**. Todos os comandos rodam dentro desta pasta.

### 1. Discord

1. Crie uma aplicação em [discord.com/developers/applications](https://discord.com/developers/applications) e adicione o bot ao servidor com os escopos `bot` e `applications.commands`.
2. No servidor, crie um **canal fórum** para o censo.
3. Copie `wrangler.example.toml` para `wrangler.toml` e preencha:
   - `DISCORD_APP_ID`: *General Information → Application ID*;
   - `GUILD_ID`: ID do servidor (clique direito no servidor → Copiar ID, com o modo desenvolvedor ligado);
   - `FORUM_CHANNEL_ID`: ID do canal fórum.

   O `wrangler.toml` está no `.gitignore`, então os seus IDs não vão para o repositório.

### 2. Banco

```
npx wrangler login
npx wrangler d1 create game-census
```
Cole o `database_id` que aparecer no `wrangler.toml` e mantenha `binding = "DB"`. Depois:
```
npx wrangler d1 execute game-census --remote --file schema.sql
```

Se o seu banco foi criado antes do filtro de multiplayer, rode também as migrações que faltarem, em ordem e uma vez só:
```
npx wrangler d1 execute game-census --remote --file migrations/0002_multiplayer.sql
npx wrangler d1 execute game-census --remote --file migrations/0003_override.sql
npx wrangler d1 execute game-census --remote --file migrations/0004_tags.sql
npx wrangler d1 execute game-census --remote --file migrations/0005_covers.sql
npx wrangler d1 execute game-census --remote --file migrations/0006_ranking.sql
```

### 3. Segredos

O wrangler pede o valor de cada um no terminal. Nunca coloque segredo em arquivo do repositório.

```
npx wrangler secret put DISCORD_PUBLIC_KEY
npx wrangler secret put DISCORD_BOT_TOKEN
npx wrangler secret put DISCORD_CLIENT_SECRET
npx wrangler secret put STEAM_API_KEY
npx wrangler secret put STATE_SECRET
```

| Segredo | Onde pegar |
|---|---|
| `DISCORD_PUBLIC_KEY` | *General Information → Public Key*. |
| `DISCORD_BOT_TOKEN` | *Bot → Reset Token*. Só aparece uma vez. |
| `DISCORD_CLIENT_SECRET` | *OAuth2 → Reset Secret*. |
| `STEAM_API_KEY` | [steamcommunity.com/dev/apikey](https://steamcommunity.com/dev/apikey). Uma chave só, a de quem hospeda o bot. A conta precisa ter o Steam Guard no celular e não pode ser limitada. Os membros não precisam de chave. |
| `STATE_SECRET` | Qualquer texto aleatório comprido. Serve para assinar o link de vínculo da Steam. |
| `SGDB_API_KEY` | Opcional. [steamgriddb.com](https://www.steamgriddb.com) → *Preferences → API*. Capas para jogos fora da Steam. |

Para gerar o `STATE_SECRET` sem ele aparecer na tela:
- PowerShell: `-join ((48..57)+(97..122) | Get-Random -Count 40 | % {[char]$_}) | npx wrangler secret put STATE_SECRET`
- nushell: `random chars --length 40 | npx wrangler secret put STATE_SECRET`
- bash: `openssl rand -hex 20 | npx wrangler secret put STATE_SECRET`

### 4. Publicar

```
npx wrangler deploy
```
Na primeira vez, ele pede para escolher um subdomínio `workers.dev`. No fim, mostra a URL do bot.

### 5. Ligar no Discord

No Developer Portal:
- *General Information → Interactions Endpoint URL*: a URL do deploy. Se salvar sem erro, a assinatura está certa.
- *OAuth2 → Redirects*: `<URL>/oauth/callback`.

Registre os comandos no servidor:
```
# PowerShell
$env:DISCORD_BOT_TOKEN="o token"; node register-commands.mjs <APPLICATION_ID> <GUILD_ID>

# nushell (o token não aparece na tela)
$env.DISCORD_BOT_TOKEN = (input -s "token: ")
node register-commands.mjs <APPLICATION_ID> <GUILD_ID>
```
Tem que sair `200 /jogo /steam /censo /ciclo /painel-steam`.

### 6. Permissões do fórum

Em *Editar canal → Permissões* no fórum do censo:
- **cargo do bot**: Ver canal, Criar postagens, Enviar mensagens em postagens, Gerenciar postagens (para desarquivar posts antigos e fixar o ranking), Ler histórico, Inserir links;
- **@everyone**: negar *Criar postagens*, para todo jogo entrar pelo `/jogo adicionar`, já com os botões. Mantenha "Enviar mensagens em postagens" liberado para o pessoal conversar dentro dos posts.

## Contagem inicial (opcional)

Para começar com o fórum já preenchido, monte `seed/perfis.json` com os jogos de cada membro (o formato está em `seed/make-seed.mjs`) e rode:
```
node seed/make-seed.mjs
npx wrangler d1 execute game-census --remote --file seed/seed.sql
```
Os dois arquivos ficam fora do Git porque têm IDs e nomes de pessoas.

## Configuração (`[vars]` no `wrangler.toml`)

| Variável | Padrão | O que é |
|---|---|---|
| `MIN_AUTO_POST` | `2` | Pessoas necessárias para um jogo vindo só da Steam ganhar post. |
| `MIN_STEAM_HOURS` | `2` | Horas mínimas na Steam para contar como "tem". |
| `SYNC_EVERY_HOURS` | `24` | De quanto em quanto tempo a Steam de cada pessoa é ressincronizada. |
| `BOT_NAME` | `game-census` | Nome que aparece no topo da página de vínculo da Steam. |
| `TAG_STEAM` | `steam` | Nome da tag do fórum para jogos da Steam. |
| `TAG_OUTSIDE` | `fora da steam` | Nome da tag para jogos que não estão na Steam. |
| `TAG_TOP` | `top 10` | Nome da tag para os jogos do topo do ranking. |
| `TOP_N` | `10` | Quantos jogos do topo ganham essa tag. |
| `PRESENCE_GAMES` | vazio | Jogos contados por quem aparece "Jogando ..." no status, separados por vírgula (ex.: `Minecraft`). Vazio desliga. |

## Limites do plano grátis

Cada execução do Worker pode fazer até 50 chamadas externas e 50 consultas ao D1. O bot controla esse orçamento sozinho e deixa o resto para o ciclo seguinte. Na prática, são até 3 sincronizações de Steam por ciclo (o ciclo roda a cada 15 minutos) e uns 10 posts novos por hora, por causa do limite do Discord para criar tópicos.

## Testes

```
node --no-warnings test/run.mjs
```
Roda tudo localmente, com D1, Discord e Steam simulados: assinatura, comandos, botões, OAuth, sincronização e o ciclo de 15 minutos.

## Estrutura

```
src/index.js            o Worker (interações, OAuth, Steam, cron)
schema.sql              tabelas do D1
migrations/             mudanças no banco para quem já tinha instalado
register-commands.mjs   registra os comandos no servidor
seed/make-seed.mjs      gera o seed a partir de perfis.json
test/                   testes locais
wrangler.example.toml   modelo de configuração
```

Os textos que aparecem para os membros estão em português, em `src/index.js`.
