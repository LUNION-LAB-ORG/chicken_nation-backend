import { EntityStatus } from '@prisma/client';

/**
 * CLIENT BLOQUÉ (24/12/2026).
 *
 * Le personnel (administrateur, call center) bloque un client : plus aucune
 * commande nulle part. L'appli et le site le déconnectent (les gardes refusent
 * déjà un compte INACTIVE à chaque requête) et refusent son code de connexion ;
 * le call center ne peut plus lui créer de commande. Un motif est exigé.
 *
 * INACTIVE n'était posé sur aucun client jusque-là : il veut dire « bloqué ».
 * ⚠️ La connexion par code remettait tout compte en ACTIVE : un client bloqué
 * se serait débloqué tout seul en se reconnectant.
 */

/** Ce que lit le client (appli, site). */
export const MESSAGE_CLIENT_BLOQUE = 'Ce compte est bloqué. Contactez le service client.';

/** Ce que lit le personnel qui veut lui créer une commande. */
export const MESSAGE_COMMANDE_CLIENT_BLOQUE =
  'Ce client est bloqué : aucune commande ne peut être créée pour lui.';

export const MOTIF_BLOCAGE_MIN = 3;
export const MOTIF_BLOCAGE_MAX = 500;

export const estBloque = (client: { entity_status?: EntityStatus | string | null } | null | undefined) =>
  client?.entity_status === EntityStatus.INACTIVE;

/** Le motif nettoyé, ou le refus à afficher. */
export function motifBlocageLu(
  motif: unknown,
  siVide = 'Indiquez pourquoi le client est bloqué.',
): { motif: string } | { refus: string } {
  const texte = typeof motif === 'string' ? motif.trim().replace(/\s+/g, ' ') : '';
  if (texte.length < MOTIF_BLOCAGE_MIN) return { refus: siVide };
  if (texte.length > MOTIF_BLOCAGE_MAX) return { refus: `Le motif ne dépasse pas ${MOTIF_BLOCAGE_MAX} caractères.` };
  return { motif: texte };
}

/** Débloqué : actif s'il s'est déjà connecté, nouveau sinon. */
export const statutApresDeblocage = (client: { last_login_at?: Date | null }) =>
  client.last_login_at ? EntityStatus.ACTIVE : EntityStatus.NEW;

/* ------------------------------------------------------------------ */
/* Points de fidélité ajoutés ou retirés par le personnel              */
/* ------------------------------------------------------------------ */

export const SENS_POINTS = ['ajouter', 'retirer'] as const;
export type SensPoints = (typeof SENS_POINTS)[number];
export const POINTS_PERSONNEL_MAX = 100000;

/** La raison inscrite sur la ligne de points : on sait d'où ils viennent. */
export const raisonPointsPersonnel = (sens: SensPoints, motif: string, auteur?: string | null) =>
  `${sens === 'ajouter' ? 'Ajoutés' : 'Retirés'} par le service client${auteur ? ` (${auteur})` : ''} : ${motif}`;
