-- CLIENT BLOQUÉ PAR LE PERSONNEL (24/12/2026).
--
-- Le call center ou l'administrateur bloque un client : plus aucune commande ni
-- connexion (entity_status INACTIVE, déjà refusé par les gardes). Ces colonnes
-- disent quand, pourquoi et par qui, pour l'afficher sur la fiche.
--
-- Additive et rejouable : quatre colonnes vides, aucune reprise de données.

ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "bloque_le" TIMESTAMP(6);
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "bloque_motif" TEXT;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "bloque_par_id" UUID;
ALTER TABLE "Customer" ADD COLUMN IF NOT EXISTS "bloque_par_nom" VARCHAR(255);
