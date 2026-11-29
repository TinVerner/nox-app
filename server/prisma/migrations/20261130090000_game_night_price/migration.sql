-- Цена вечера в BYN; 0 — бесплатно. Колонка потерялась при переделке схемы в twenty_one_tables.
ALTER TABLE "game_nights" ADD COLUMN "price" DECIMAL(8,2) NOT NULL DEFAULT 0;
