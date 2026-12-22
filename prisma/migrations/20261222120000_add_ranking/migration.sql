-- AlterTable
ALTER TABLE "User" ADD COLUMN     "nickname" TEXT,
ADD COLUMN     "nicknameKey" TEXT,
ADD COLUMN     "nicknameSetOn" DATE,
ADD COLUMN     "rankingOptIn" BOOLEAN NOT NULL DEFAULT false;

-- CreateTable
CREATE TABLE "RankingConsent" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "optIn" BOOLEAN NOT NULL,
    "textVersion" TEXT NOT NULL,
    "at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "RankingConsent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "RankingConsent_userId_at_idx" ON "RankingConsent"("userId", "at");

-- CreateIndex
CREATE UNIQUE INDEX "User_nicknameKey_key" ON "User"("nicknameKey");

-- AddForeignKey
ALTER TABLE "RankingConsent" ADD CONSTRAINT "RankingConsent_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

