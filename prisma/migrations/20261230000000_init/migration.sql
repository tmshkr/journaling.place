-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "NotificationTopic" AS ENUM ('prompt_of_the_day');

-- CreateEnum
CREATE TYPE "JournalStatus" AS ENUM ('ACTIVE', 'TRASHED', 'DELETED');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT NOT NULL,
    "image" TEXT,
    "emailVerified" BOOLEAN NOT NULL DEFAULT false,
    "salt" BYTEA,
    "keyCheckCiphertext" BYTEA,
    "keyCheckIv" BYTEA,
    "syncSeq" INTEGER NOT NULL DEFAULT 0,
    "emailNotifications" "NotificationTopic"[] DEFAULT ARRAY['prompt_of_the_day']::"NotificationTopic"[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "token" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "ipAddress" TEXT,
    "userAgent" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "accountId" TEXT NOT NULL,
    "providerId" TEXT NOT NULL,
    "accessToken" TEXT,
    "refreshToken" TEXT,
    "accessTokenExpiresAt" TIMESTAMPTZ(3),
    "refreshTokenExpiresAt" TIMESTAMPTZ(3),
    "scope" TEXT,
    "idToken" TEXT,
    "password" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Verification" (
    "id" TEXT NOT NULL,
    "identifier" TEXT NOT NULL,
    "value" TEXT NOT NULL,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Verification_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "TestSignInLink" (
    "email" TEXT NOT NULL,
    "url" TEXT NOT NULL,

    CONSTRAINT "TestSignInLink_pkey" PRIMARY KEY ("email")
);

-- CreateTable
CREATE TABLE "Prompt" (
    "id" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "stub" TEXT,
    "tags" TEXT[],
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Prompt_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Journal" (
    "id" TEXT NOT NULL,
    "authorId" TEXT NOT NULL,
    "promptId" TEXT,
    "ciphertext" BYTEA,
    "iv" BYTEA,
    "status" "JournalStatus" NOT NULL DEFAULT 'ACTIVE',
    "trashedAt" TIMESTAMPTZ(3),
    "version" INTEGER NOT NULL DEFAULT 0,
    "syncSeq" INTEGER NOT NULL,
    "contentId" TEXT NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Journal_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "Session_token_key" ON "Session"("token");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE INDEX "Verification_identifier_idx" ON "Verification"("identifier");

-- CreateIndex
CREATE UNIQUE INDEX "Prompt_text_key" ON "Prompt"("text");

-- CreateIndex
CREATE INDEX "Journal_promptId_idx" ON "Journal"("promptId");

-- CreateIndex
CREATE UNIQUE INDEX "Journal_authorId_syncSeq_key" ON "Journal"("authorId", "syncSeq");

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_authorId_fkey" FOREIGN KEY ("authorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_promptId_fkey" FOREIGN KEY ("promptId") REFERENCES "Prompt"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Everything from here on is written by hand, because schema.prisma can't
-- express it.

ALTER TABLE "User" ALTER COLUMN "emailNotifications" SET NOT NULL;

-- Ids are 24 lowercase hex characters, which devices also make and compare.
-- Better Auth gives some verifications ids of its own, so those can be anything.
ALTER TABLE "User" ADD CONSTRAINT "User_id_format" CHECK ("id" ~ '^[0-9a-f]{24}$');
ALTER TABLE "Session" ADD CONSTRAINT "Session_id_format" CHECK ("id" ~ '^[0-9a-f]{24}$');
ALTER TABLE "Account" ADD CONSTRAINT "Account_id_format" CHECK ("id" ~ '^[0-9a-f]{24}$');
ALTER TABLE "Prompt" ADD CONSTRAINT "Prompt_id_format" CHECK ("id" ~ '^[0-9a-f]{24}$');
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_id_format" CHECK ("id" ~ '^[0-9a-f]{24}$');

-- Without its iv, a ciphertext can't be decrypted.
ALTER TABLE "Journal" ADD CONSTRAINT "Journal_text_complete"
  CHECK (("ciphertext" IS NULL) = ("iv" IS NULL));

ALTER TABLE "User" ADD CONSTRAINT "User_keyCheck_complete"
  CHECK (("keyCheckCiphertext" IS NULL) = ("keyCheckIv" IS NULL));
ALTER TABLE "User" ADD CONSTRAINT "User_keyCheck_needs_salt"
  CHECK ("keyCheckCiphertext" IS NULL OR "salt" IS NOT NULL);

-- A key check that was made with another salt's key refuses the right password,
-- which locks the user out. A CHECK can't see what the row was before.
CREATE FUNCTION refuse_salt_with_old_key_check() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'A new salt needs a new keyCheck, or none'
    USING ERRCODE = 'check_violation';
END;
$$;

CREATE TRIGGER "User_salt_with_keyCheck"
  BEFORE UPDATE ON "User"
  FOR EACH ROW
  WHEN (
    NEW."salt" IS DISTINCT FROM OLD."salt"
    AND NEW."keyCheckCiphertext" IS NOT NULL
    AND NEW."keyCheckCiphertext" IS NOT DISTINCT FROM OLD."keyCheckCiphertext"
    AND NEW."keyCheckIv" IS NOT DISTINCT FROM OLD."keyCheckIv"
  )
  EXECUTE FUNCTION refuse_salt_with_old_key_check();
