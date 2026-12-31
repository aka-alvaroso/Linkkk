-- CreateTable
CREATE TABLE "BlockedAccess" (
    "id" SERIAL NOT NULL,
    "linkId" INTEGER NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ip" TEXT NOT NULL,
    "country" TEXT NOT NULL,
    "browser" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'direct',
    "isVPN" BOOLEAN NOT NULL DEFAULT false,
    "isDatacenter" BOOLEAN NOT NULL DEFAULT false,
    "reason" TEXT,

    CONSTRAINT "BlockedAccess_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "BlockedAccess_linkId_createdAt_idx" ON "BlockedAccess"("linkId", "createdAt");

-- AddForeignKey
ALTER TABLE "BlockedAccess" ADD CONSTRAINT "BlockedAccess_linkId_fkey" FOREIGN KEY ("linkId") REFERENCES "Link"("id") ON DELETE CASCADE ON UPDATE CASCADE;

