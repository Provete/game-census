-- Exceções manuais do censo (/censo liberar | barrar | auto). Rodar uma vez, depois da 0002:
--   npx wrangler d1 execute <nome-do-banco> --remote --file migrations/0003_override.sql
ALTER TABLE games ADD COLUMN override INTEGER;
