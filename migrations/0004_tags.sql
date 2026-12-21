-- Tags do fórum (steam / fora da steam). Rodar uma vez, depois da 0003:
--   npx wrangler d1 execute <nome-do-banco> --remote --file migrations/0004_tags.sql
ALTER TABLE games ADD COLUMN tag_state TEXT;
