-- Biometría (huella o rostro) para entrar a la cuenta: credenciales WebAuthn de cada usuario
CREATE TABLE "passkey_credenciales" (
    "id" TEXT NOT NULL,
    "user_id" TEXT NOT NULL,
    "credential_id" TEXT NOT NULL,
    "public_key" BYTEA NOT NULL,
    "contador" INTEGER NOT NULL DEFAULT 0,
    "transportes" TEXT,
    "nombre" TEXT,
    "creado_at" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "ultimo_uso_at" TIMESTAMP(3),

    CONSTRAINT "passkey_credenciales_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "passkey_credenciales_credential_id_key" ON "passkey_credenciales"("credential_id");
CREATE INDEX "passkey_credenciales_user_id_idx" ON "passkey_credenciales"("user_id");

ALTER TABLE "passkey_credenciales" ADD CONSTRAINT "passkey_credenciales_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE;
