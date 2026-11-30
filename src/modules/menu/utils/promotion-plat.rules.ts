import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';

/**
 * FIN D'UN PLAT EN PROMOTION (30/11). Règles pures.
 *
 * Un plat en promotion peut porter une date de fin (`promotion_ends_at`). La
 * règle qui décide du prix facturé ne change pas (`is_promotion` et un prix
 * réduit, cf. `vitrine-promotions.util.ts`) : à l'heure dite, une tâche remet
 * simplement `is_promotion` à faux (`DishPromotionTask`).
 */

/**
 * Ce que l'enregistrement d'un plat garde de la fin de sa promotion :
 *  - plat sorti de promotion : la date est effacée ;
 *  - date déjà passée sur un plat en promotion : refus (la promotion
 *    s'arrêterait dans la minute, ce n'est pas ce que voulait la personne) ;
 *  - champ absent du formulaire : rien ne change.
 */
export function finDePromotionEnregistree(
  recu: { is_promotion?: boolean; promotion_ends_at?: Date | null },
  maintenant: Date,
): { promotion_ends_at?: Date | null } {
  if (recu.is_promotion === false) return { promotion_ends_at: null };
  if (recu.promotion_ends_at === undefined) return {};
  if (recu.promotion_ends_at && recu.promotion_ends_at.getTime() <= maintenant.getTime()) {
    throw new BadRequestException('La fin de la promotion est déjà passée.');
  }
  return { promotion_ends_at: recu.promotion_ends_at };
}

/** Les plats dont la promotion est arrivée à son terme. */
export function promotionsFiniesWhere(maintenant: Date): Prisma.DishWhereInput {
  return { is_promotion: true, promotion_ends_at: { lte: maintenant } };
}

/** Ce que la tâche écrit sur un plat dont la promotion est finie : le prix réduit reste en mémoire, sans s'appliquer. */
export const FIN_DE_PROMOTION: Prisma.DishUpdateManyMutationInput = { is_promotion: false, promotion_ends_at: null };
