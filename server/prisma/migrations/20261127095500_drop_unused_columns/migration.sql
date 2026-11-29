-- Drop unused columns: avatar never used, host notify goes to notifications, scoring ignores penalties.

ALTER TABLE "users" DROP COLUMN IF EXISTS "avatar_path";
ALTER TABLE "bookings" DROP COLUMN IF EXISTS "host_notified_at";
ALTER TABLE "party_players" DROP COLUMN IF EXISTS "penalty_points";
