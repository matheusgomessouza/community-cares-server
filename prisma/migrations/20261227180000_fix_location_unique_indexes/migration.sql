-- The first migrations put "id" in these unique indexes. "id" is unique, so the
-- database never refused a duplicate place, and the 409 replies of
-- POST /locations, PATCH /locations and POST /pending-locations never happened.
--
-- The lock stops every write to the 2 tables until the new indexes exist, so no
-- copy can come in after the check. The order is the order of the approval
-- (PendingLocations, then Locations), so the lock cannot wait in a cycle with
-- it. The lock timeout stops a long wait that would hold the reads.
--
-- If a table holds a copy, or if the lock waits more than 5 s, the migration
-- stops with an error, and the indexes stay as they were. The deploy fails, and
-- every later deploy fails too until someone acts. To continue: remove the
-- copies, run
-- `npx prisma migrate resolve --rolled-back 20261227180000_fix_location_unique_indexes`,
-- and deploy again.
DO $$
BEGIN
    PERFORM set_config('lock_timeout', '5s', true);
    LOCK TABLE "PendingLocations", "Locations" IN ACCESS EXCLUSIVE MODE;

    IF EXISTS (
        SELECT 1 FROM "Locations"
        GROUP BY "name", "address", "coords"
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'Locations has 2 or more rows with the same name, address and coords';
    END IF;

    IF EXISTS (
        SELECT 1 FROM "PendingLocations"
        GROUP BY "name", "address", "coords"
        HAVING count(*) > 1
    ) THEN
        RAISE EXCEPTION 'PendingLocations has 2 or more rows with the same name, address and coords';
    END IF;

    DROP INDEX "Locations_id_name_address_coords_key";
    CREATE UNIQUE INDEX "Locations_name_address_coords_key" ON "Locations"("name", "address", "coords");
    DROP INDEX "PendingLocations_id_name_address_coords_key";
    CREATE UNIQUE INDEX "PendingLocations_name_address_coords_key" ON "PendingLocations"("name", "address", "coords");
END $$;
