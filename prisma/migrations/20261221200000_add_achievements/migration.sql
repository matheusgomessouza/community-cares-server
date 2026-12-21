-- AlterTable
ALTER TABLE "PendingLocations" ADD COLUMN     "authorSubject" TEXT;

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "approvedSuggestions" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "filterUseCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "filterUseOn" DATE;

-- CreateTable
CREATE TABLE "AchievementUnlock" (
    "userId" TEXT NOT NULL,
    "achievement" TEXT NOT NULL,
    "catalogVersion" INTEGER NOT NULL,
    "unlockedOn" DATE NOT NULL,

    CONSTRAINT "AchievementUnlock_pkey" PRIMARY KEY ("userId","achievement")
);

-- CreateTable
CREATE TABLE "UsageDay" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,

    CONSTRAINT "UsageDay_pkey" PRIMARY KEY ("userId","day")
);

-- CreateTable
CREATE TABLE "OpenedPlace" (
    "userId" TEXT NOT NULL,
    "locationId" INTEGER NOT NULL,
    "openedOn" DATE NOT NULL,

    CONSTRAINT "OpenedPlace_pkey" PRIMARY KEY ("userId","locationId")
);

-- CreateIndex
CREATE INDEX "AchievementUnlock_unlockedOn_idx" ON "AchievementUnlock"("unlockedOn");

-- CreateIndex
CREATE INDEX "OpenedPlace_locationId_idx" ON "OpenedPlace"("locationId");

-- CreateIndex
CREATE INDEX "PendingLocations_authorSubject_idx" ON "PendingLocations"("authorSubject");

-- AddForeignKey
ALTER TABLE "AchievementUnlock" ADD CONSTRAINT "AchievementUnlock_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "UsageDay" ADD CONSTRAINT "UsageDay_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpenedPlace" ADD CONSTRAINT "OpenedPlace_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "OpenedPlace" ADD CONSTRAINT "OpenedPlace_locationId_fkey" FOREIGN KEY ("locationId") REFERENCES "Locations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
