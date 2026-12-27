-- The first migrations put "id" in these unique indexes. "id" is unique, so the
-- database never refused a duplicate place, and the 409 replies of
-- POST /locations and POST /pending-locations never happened.
--
-- A table that already holds a duplicate place keeps its old index. Postgres
-- writes the warning to its server log; `prisma migrate deploy` does not print
-- it. A failed CREATE UNIQUE INDEX would mark the migration as failed, and then
-- every later deploy stops until someone resolves it by hand.
DO $$
BEGIN
    IF EXISTS (
        SELECT 1 FROM "Locations"
        GROUP BY "name", "address", "coords"
        HAVING count(*) > 1
    ) THEN
        RAISE WARNING 'Locations has duplicate places: the unique index stays on (id, name, address, coords)';
    ELSE
        DROP INDEX "Locations_id_name_address_coords_key";
        CREATE UNIQUE INDEX "Locations_name_address_coords_key" ON "Locations"("name", "address", "coords");
    END IF;

    IF EXISTS (
        SELECT 1 FROM "PendingLocations"
        GROUP BY "name", "address", "coords"
        HAVING count(*) > 1
    ) THEN
        RAISE WARNING 'PendingLocations has duplicate places: the unique index stays on (id, name, address, coords)';
    ELSE
        DROP INDEX "PendingLocations_id_name_address_coords_key";
        CREATE UNIQUE INDEX "PendingLocations_name_address_coords_key" ON "PendingLocations"("name", "address", "coords");
    END IF;
END $$;
