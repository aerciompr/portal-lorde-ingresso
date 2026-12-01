-- Migração cirúrgica: Promoção de Par (Casadinha) em Lote e TicketType.
-- Segura para produção: só adiciona colunas ausentes; não altera nem remove dados existentes.
-- Idempotente: pode ser executada mais de uma vez sem erro.

SET @db := DATABASE();

-- Lote
SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'Lote' AND COLUMN_NAME = 'pairPriceCents') = 0,
  'ALTER TABLE `Lote` ADD COLUMN `pairPriceCents` INT NULL', 'SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'Lote' AND COLUMN_NAME = 'pairOnly') = 0,
  'ALTER TABLE `Lote` ADD COLUMN `pairOnly` BOOLEAN NOT NULL DEFAULT 0', 'SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'Lote' AND COLUMN_NAME = 'maxPairsPerOrder') = 0,
  'ALTER TABLE `Lote` ADD COLUMN `maxPairsPerOrder` INT NULL', 'SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

-- TicketType
SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'TicketType' AND COLUMN_NAME = 'pairPriceCents') = 0,
  'ALTER TABLE `TicketType` ADD COLUMN `pairPriceCents` INT NULL', 'SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'TicketType' AND COLUMN_NAME = 'pairOnly') = 0,
  'ALTER TABLE `TicketType` ADD COLUMN `pairOnly` BOOLEAN NOT NULL DEFAULT 0', 'SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;

SET @sql := IF((SELECT COUNT(*) FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = @db AND TABLE_NAME = 'TicketType' AND COLUMN_NAME = 'maxPairsPerOrder') = 0,
  'ALTER TABLE `TicketType` ADD COLUMN `maxPairsPerOrder` INT NULL', 'SELECT 1'); PREPARE stmt FROM @sql; EXECUTE stmt; DEALLOCATE PREPARE stmt;
