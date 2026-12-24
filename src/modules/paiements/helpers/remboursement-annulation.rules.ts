/**
 * Ce que fait le serveur quand on annule une commande DÉJÀ PAYÉE.
 *
 * Avant le 24/12/2026, l'annulation remboursait toujours d'elle-même (KKiaPay
 * ou Paystack) et, si le remboursement échouait, créait un bon d'achat de
 * 90 jours annoncé au client. Le client a demandé de ne plus le faire et de
 * pouvoir le régler (Paramètres > Vente > Paiements).
 *
 * - `a_la_main` (défaut) : rien ne part. La commande s'affiche « À rembourser »
 *   et un administrateur ou le gérant rembourse depuis l'onglet Paiement.
 * - `automatique` : le remboursement part à l'annulation ; s'il échoue, rien
 *   d'autre, la commande reste « À rembourser ».
 * - `automatique_ou_bon` : l'ancien fonctionnement.
 */
export const CLE_REMBOURSEMENT_ANNULATION = 'paiements.remboursement_annulation';

export const MODES_REMBOURSEMENT_ANNULATION = ['a_la_main', 'automatique', 'automatique_ou_bon'] as const;
export type ModeRemboursementAnnulation = (typeof MODES_REMBOURSEMENT_ANNULATION)[number];

export const MODE_REMBOURSEMENT_PAR_DEFAUT: ModeRemboursementAnnulation = 'a_la_main';

/**
 * Le mode en vigueur d'après la valeur enregistrée. Absente ou inconnue :
 * à la main. Dans le doute, aucun argent ne part et aucun bon n'est créé.
 */
export function modeRemboursementLu(valeur: string | null | undefined): ModeRemboursementAnnulation {
  const v = String(valeur ?? '').trim().toLowerCase();
  return (MODES_REMBOURSEMENT_ANNULATION as readonly string[]).includes(v)
    ? (v as ModeRemboursementAnnulation)
    : MODE_REMBOURSEMENT_PAR_DEFAUT;
}

export const rembourseALAnnulation = (mode: ModeRemboursementAnnulation): boolean => mode !== 'a_la_main';

export const bonSiRemboursementEchoue = (mode: ModeRemboursementAnnulation): boolean =>
  mode === 'automatique_ou_bon';
