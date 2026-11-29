-- Drop booking guests (nameless party seats use player_name only).
-- Add global ratings table (no seasons) for Excel import/export and standings.

ALTER TABLE "party_players" DROP CONSTRAINT IF EXISTS "party_players_booking_guest_id_fkey";
DROP INDEX IF EXISTS "party_players_booking_guest_id_idx";
ALTER TABLE "party_players" DROP COLUMN IF EXISTS "booking_guest_id";

DROP TABLE IF EXISTS "booking_guests";

CREATE TABLE "ratings" (
    "id" SERIAL NOT NULL,
    "user_id" INTEGER NOT NULL,
    "points" DECIMAL(10,2) NOT NULL DEFAULT 0,
    "games" INTEGER NOT NULL DEFAULT 0,
    "wins" INTEGER NOT NULL DEFAULT 0,
    "updated_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ratings_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "ratings_user_id_key" ON "ratings"("user_id");

ALTER TABLE "ratings" ADD CONSTRAINT "ratings_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
