-- Banco D1 do contador de jogos (Symbolic Machine)

CREATE TABLE IF NOT EXISTS games (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  name        TEXT    NOT NULL,
  norm        TEXT    NOT NULL UNIQUE,        -- nome normalizado, pra achar duplicata
  steam_appid INTEGER UNIQUE,                 -- null pra jogo fora da Steam
  thread_id   TEXT,                           -- post no fórum (null = ainda não publicado)
  dirty       INTEGER NOT NULL DEFAULT 0,     -- 1 = o post precisa ser atualizado
  mp          INTEGER,                        -- NULL = não checado | 1 = multiplayer | 2 = single player com Metacritic | 0 = single player sem Metacritic | -1 = não deu pra saber
  override    INTEGER,                        -- exceção manual: NULL = regra automática | 1 = liberado | 0 = barrado
  tag_state   TEXT,                           -- tags aplicadas no post: 'steam' | 'fora' | '' mais '+top' (NULL = nenhuma)
  top         INTEGER NOT NULL DEFAULT 0,     -- 1 = está no topo do ranking (ganha a tag de top)
  image_url   TEXT,                           -- capa que não vem da Steam (SteamGridDB ou /censo capa)
  img_tried   INTEGER NOT NULL DEFAULT 0,     -- 1 = já procurou capa no SteamGridDB
  looked_up   INTEGER NOT NULL DEFAULT 0,     -- 1 = já procurou o jogo na loja da Steam
  created_by  TEXT,
  created_at  INTEGER NOT NULL
);

-- status: joga | quer | fora   (fora = a pessoa clicou em Sair; nada automático sobrescreve)
-- source: manual | perfil | steam   (só linhas 'steam' são apagadas/reescritas pela sincronização;
--         'perfil' = veio do Discord: perfil lido no começo ou visto jogando pela presença)
CREATE TABLE IF NOT EXISTS entries (
  game_id    INTEGER NOT NULL REFERENCES games(id) ON DELETE CASCADE,
  user_id    TEXT    NOT NULL,
  status     TEXT    NOT NULL CHECK (status IN ('joga','quer','fora')),
  source     TEXT    NOT NULL CHECK (source IN ('manual','perfil','steam')),
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (game_id, user_id)
);
CREATE INDEX IF NOT EXISTS entries_user ON entries(user_id);

CREATE TABLE IF NOT EXISTS steam_links (
  user_id    TEXT PRIMARY KEY,
  steam_id   TEXT NOT NULL,
  steam_name TEXT,
  linked_at  INTEGER NOT NULL,
  last_sync  INTEGER NOT NULL DEFAULT 0,
  private    INTEGER NOT NULL DEFAULT 0      -- 1 = perfil/biblioteca da Steam fechada
);

-- chave/valor do bot (id do post do ranking etc.)
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
