-- The column has no default when Postgres adds it, so the locations that
-- already wait in the queue keep a null date. With the default in the ADD
-- COLUMN, Postgres gives every old row the time of this migration, and the
-- admin queue shows a false "Recebido" date.
ALTER TABLE "PendingLocations" ADD COLUMN "createdAt" TIMESTAMP(3);

ALTER TABLE "PendingLocations" ALTER COLUMN "createdAt" SET DEFAULT CURRENT_TIMESTAMP;
