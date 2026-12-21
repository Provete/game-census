-- Para bancos criados antes do filtro de multiplayer. Rodar uma vez:
--   npx wrangler d1 execute <nome-do-banco> --remote --file migrations/0002_multiplayer.sql
ALTER TABLE games ADD COLUMN mp INTEGER;
ALTER TABLE games ADD COLUMN looked_up INTEGER NOT NULL DEFAULT 0;
-- jogos que já têm appid já foram procurados na loja
UPDATE games SET looked_up = 1 WHERE steam_appid IS NOT NULL;
