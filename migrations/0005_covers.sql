-- Capas para jogos fora da Steam. Rodar uma vez, depois da 0004:
--   npx wrangler d1 execute <nome-do-banco> --remote --file migrations/0005_covers.sql
ALTER TABLE games ADD COLUMN image_url TEXT;
ALTER TABLE games ADD COLUMN img_tried INTEGER NOT NULL DEFAULT 0;
