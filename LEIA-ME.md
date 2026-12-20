# game-census: contador de jogos para um servidor do Discord

Um bot que roda no Cloudflare Workers, de graça. Ele só "acorda" quando alguém clica num botão ou usa um comando. Fora isso, tem um ciclo de hora em hora que sincroniza a Steam de quem vinculou e atualiza os posts.

## O que ele faz
- **🧮┆game-census** (fórum na ☣ Zona de Contenção): cada jogo tem um post. A prévia do post mostra quantas pessoas têm o jogo e quantas querem, e a mensagem lista os nomes. Os botões são ■ Tenho, ◩ Quero e □ Sair.
- `/jogo adicionar <nome>`: cria o post de um jogo. O autocomplete sugere jogos da Steam e também aceita jogos de fora dela, como LoL. Se o jogo já tem post, o bot só aponta para ele.
- `/jogo quem <nome>`: chama todo mundo que joga aquele jogo.
- `/jogo lista`: mostra os 25 jogos com mais gente.
- `/steam vincular`, `/steam sincronizar`, `/steam desvincular`: o bot lê a Steam que a pessoa conectou no Discord. Conta os jogos com 2h ou mais e põe a wishlist em "quero comprar".
- **O que a pessoa marca à mão sempre vence a Steam.** Se ela clicou em Sair, a sincronização não coloca o jogo de volta.
- Um jogo detectado (pela Steam ou pelos perfis) só ganha post quando 2 pessoas ou mais jogam. O `/jogo adicionar` cria o post sempre. Esses limites ficam em `MIN_AUTO_POST` e `MIN_STEAM_HOURS`, no `wrangler.toml`.

## Onde pegar cada segredo

Os segredos são cinco, e todos são só seus. Ninguém do server precisa criar nada. **Nunca cole um segredo no chat nem em arquivo.** Eles só entram pelo `npx wrangler secret put ...`, que pede o valor no terminal.

| Segredo | Onde pegar |
|---|---|
| `DISCORD_PUBLIC_KEY` | discord.com/developers/applications → seu bot → **General Information** → **Public Key** → Copy. Não é secreta, mas vai junto. |
| `DISCORD_BOT_TOKEN` | Mesma aplicação → **Bot** → **Reset Token** → Copy. O token só aparece uma vez. Resetar invalida o antigo. |
| `DISCORD_CLIENT_SECRET` | Mesma aplicação → **OAuth2** → **Client Secret** → **Reset Secret** → Copy. |
| `STEAM_API_KEY` | steamcommunity.com/dev/apikey, logado na **sua** Steam. Domínio: qualquer um (por exemplo `purgatorio`). Marque que aceita os termos, clique em Register e aprove no app Steam do celular. A conta precisa ter o **Steam Guard no celular** e não pode ser limitada (precisa ter gasto o equivalente a US$ 5 na loja). **É uma chave só, a sua.** Os membros não precisam de chave: eles só conectam a Steam no Discord e usam `/steam vincular`. |
| `STATE_SECRET` | Inventado por você. Qualquer texto aleatório comprido. Para gerar um no PowerShell: `-join ((48..57)+(97..122) \| Get-Random -Count 40 \| % {[char]$_})` |

## Instalação (uma vez, no PowerShell, dentro desta pasta)

Antes de tudo, copie `wrangler.example.toml` para `wrangler.toml` e preencha os IDs. O `wrangler.toml` fica fora do Git (está no `.gitignore`), então os IDs do seu servidor não vão para o GitHub.

Você precisa do Node.js instalado.

1. **Discord Developer Portal → seu bot**
   - *General Information*: copie o **Application ID** e coloque em `DISCORD_APP_ID`, no `wrangler.toml`. Copie também a **Public Key**, que vai ser usada no passo 4.
   - *OAuth2*: clique em **Reset Secret** e copie o **Client Secret** (passo 4).
   - *Bot*: tenha o **token** em mãos. Se não tiver, faça um reset.
2. **Chave da Steam**: pegue em https://steamcommunity.com/dev/apikey (domínio: qualquer um, por exemplo `purgatorio`).
3. **Banco de dados**
   ```
   npx wrangler login
   npx wrangler d1 create game-census
   ```
   Cole o `database_id` que aparecer no `wrangler.toml`. Depois rode:
   ```
   npx wrangler d1 execute game-census --remote --file schema.sql
   npx wrangler d1 execute game-census --remote --file seed/seed.sql
   ```
   O segundo é opcional: carrega uma contagem inicial. Monte `seed/perfis.json` (formato em `seed/make-seed.mjs`) e rode `node seed/make-seed.mjs` para gerar o `seed.sql`. Os dois ficam fora do Git porque têm IDs e nomes de pessoas.
4. **Segredos**: o wrangler pede o valor de cada um.
   ```
   npx wrangler secret put DISCORD_PUBLIC_KEY
   npx wrangler secret put DISCORD_BOT_TOKEN
   npx wrangler secret put DISCORD_CLIENT_SECRET
   npx wrangler secret put STEAM_API_KEY
   npx wrangler secret put STATE_SECRET
   ```
   O `STATE_SECRET` pode ser qualquer texto aleatório comprido.
5. **Publicar**
   ```
   npx wrangler deploy
   ```
   O comando mostra a URL, algo como `https://game-census.<seu-subdominio>.workers.dev`.
6. **De volta ao Developer Portal**
   - *General Information → Interactions Endpoint URL*: cole a URL e salve. O Discord testa na hora; se salvar, a assinatura está certa.
   - *OAuth2 → Redirects*: adicione `<URL>/oauth/callback`.
7. **Comandos**
   ```
   $env:DISCORD_BOT_TOKEN="o token"; node register-commands.mjs <APPLICATION_ID> <ID_DO_SERVIDOR>
   ```
   No nushell: `$env.DISCORD_BOT_TOKEN = (input -s "token: ")` e depois `node register-commands.mjs <APPLICATION_ID> <ID_DO_SERVIDOR>`.
8. **Permissões no 🧮┆game-census** (Editar canal → Permissões)
   - Cargo do bot: Ver canal, **Criar postagens**, Enviar mensagens em tópicos, **Gerenciar tópicos e postagens** (para desarquivar posts velhos), Inserir links.
   - @everyone: desligar **Criar postagens**, para todo post nascer pelo `/jogo adicionar`, já com os botões. Deixar ligado "Enviar mensagens em tópicos", para o pessoal conversar dentro do post.

Os 13 jogos que já têm 2 pessoas ou mais aparecem no fórum no próximo ciclo (minuto 17 de cada hora). As capas vêm da Steam quando o nome bate.

## Limites do plano grátis
Cada execução pode fazer até 50 chamadas externas e 50 consultas ao banco. O bot controla isso sozinho e deixa o que sobrar para o próximo ciclo. Isso dá 3 sincronizações de Steam por hora, ou seja, cerca de 70 pessoas por dia.

## Testes
`node --no-warnings test/run.mjs` roda tudo localmente, com Discord e Steam simulados.
