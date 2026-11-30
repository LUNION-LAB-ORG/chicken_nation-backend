import { OrderChannel } from '@prisma/client';
import { CanalOffre, canalDesOffres } from './canal-commande.rules';

/**
 * Client dont dépendent les offres de l'aperçu des frais de livraison.
 *
 *  - client connecté : lui-même, quel que soit le paramètre reçu ;
 *  - personnel : le client de la commande en cours de saisie, s'il y en a un ;
 *  - invité : personne. Le paramètre est ignoré, sinon n'importe qui saurait
 *    qui est étudiant ou VIP à partir d'un identifiant.
 */
export function clientDeLApercu(
  principal: { id?: string; role?: unknown } | null | undefined,
  customerId?: string,
): string | null {
  if (!principal) return null;
  if ('role' in principal) return customerId ?? null;
  return principal.id ?? null;
}

/**
 * Canal sous lequel l'aperçu cherche les offres de livraison (30/11).
 *
 *  - client connecté ou invité (application, site) : APP ;
 *  - personnel, nouvelle commande : CALL_CENTER, comme la création
 *    (`OrderService.create`). Une offre « App uniquement » n'y entre plus ;
 *  - personnel, commande en cours de modification : le canal où elle est née
 *    (`canalDesOffres`). Corriger l'adresse d'une commande de l'application
 *    ne lui retire pas l'offre de l'application.
 */
export function canalDeLApercu(
  principal: { id?: string; role?: unknown } | null | undefined,
  commande?: { channel?: OrderChannel | string | null; auto?: boolean | null } | null,
): CanalOffre {
  if (!principal || !('role' in principal)) return 'APP';
  return commande ? canalDesOffres(commande) : 'CALL_CENTER';
}
