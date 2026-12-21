-- Ranking fixado + tag de top. Rodar uma vez, depois da 0005:
--   npx wrangler d1 execute <nome-do-banco> --remote --file migrations/0006_ranking.sql
ALTER TABLE games ADD COLUMN top INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT
);
