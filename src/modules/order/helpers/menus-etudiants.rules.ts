import { DishAudience } from '@prisma/client';
import { LigneAssiette } from './coupon.helper';

/**
 * MENUS ÉTUDIANTS ET RÉDUCTIONS (24/12/2026) : règles pures.
 *
 * Un menu étudiant (plat dont `audiences` contient ETUDIANT) a déjà son prix
 * étudiant : il ne reçoit ni bon d'achat, ni code promo, ni points de
 * fidélité. Décisions du 24/12 :
 *  - panier mixte : la réduction porte sur le reste du panier ; le minimum
 *    d'un code promo se juge aussi sur ce reste ;
 *  - le menu étudiant fait toujours GAGNER des points (rien ne change au gain).
 *
 * Les campagnes de promotion (`promotion_id`) ne sont pas concernées.
 */

export const MESSAGE_MENUS_ETUDIANTS =
  "Les menus étudiants ne bénéficient d'aucun bon, code promo ni point de fidélité.";

/** Ajouté au refus du minimum d'un code promo quand le panier a un menu étudiant. */
export const PRECISION_MINIMUM_MENUS_ETUDIANTS = 'Les menus étudiants ne comptent pas.';

type PlatAudiences = { audiences?: readonly DishAudience[] | null };

export function estMenuEtudiant(plat?: PlatAudiences | null): boolean {
  return !!plat?.audiences?.includes(DishAudience.ETUDIANT);
}

/** Identifiants des menus étudiants parmi des plats chargés. */
export function idsMenusEtudiants(plats: readonly (PlatAudiences & { id: string })[]): Set<string> {
  return new Set(plats.filter(estMenuEtudiant).map((p) => p.id));
}

/** Part du panier sur laquelle portent bons, codes promo et points. */
export interface PartRemisable {
  /** Montant des articles hors menus étudiants (suppléments de ces lignes compris). */
  montant: number;
  /** Assiette des codes promo, sans les lignes de menus étudiants. */
  assiette: LigneAssiette[];
  /** Lignes de menus étudiants écartées (0 : rien ne change). */
  menusEtudiants: number;
}

/**
 * `netAmount` : articles de la commande, suppléments compris. `lignes` : le
 * total réel de chaque ligne (plat, options, suppléments), pour retirer d'un
 * menu étudiant tout ce que sa ligne coûte.
 */
export function partRemisable(params: {
  netAmount: number;
  lignes: readonly { dish_id: string; total: number }[];
  assiette: readonly LigneAssiette[];
  menusEtudiants: ReadonlySet<string>;
}): PartRemisable {
  const { menusEtudiants } = params;
  const netAmount = Math.max(0, Number(params.netAmount) || 0);
  if (menusEtudiants.size === 0) {
    return { montant: netAmount, assiette: [...params.assiette], menusEtudiants: 0 };
  }
  const etudiantes = params.lignes.filter((l) => menusEtudiants.has(l.dish_id));
  const partEtudiante = etudiantes.reduce((t, l) => t + Math.max(0, Number(l.total) || 0), 0);
  // Centimes : un total de lignes à virgule ne doit pas laisser 0,000001 F.
  const montant = Math.max(0, Math.round((netAmount - partEtudiante) * 100) / 100);
  return {
    montant,
    assiette: params.assiette.filter((l) => !menusEtudiants.has(l.dish_id)),
    menusEtudiants: etudiantes.length,
  };
}

/** Le panier n'a QUE des menus étudiants : aucun coupon ne peut rien y retirer. */
export function rienDeRemisable(part: PartRemisable): boolean {
  return part.menusEtudiants > 0 && part.montant <= 0;
}
