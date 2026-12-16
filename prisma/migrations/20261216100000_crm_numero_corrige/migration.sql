-- NUMÉRO CORRIGÉ DEPUIS LA FICHE CONTACT (16/12/2026).
--
-- Le centre d'appels peut corriger le numéro d'un contact qui n'a pas de
-- compte sur l'application (numéro mal relevé en caisse). Le journal de la
-- fiche garde la trace de l'ancien numéro sous ce type d'événement.
--
-- Additive et rejouable. PostgreSQL refuse d'employer une valeur d'enum dans
-- la transaction qui l'ajoute : aucune reprise de données ici.

ALTER TYPE "CrmEventType" ADD VALUE IF NOT EXISTS 'NUMERO_CORRIGE';
