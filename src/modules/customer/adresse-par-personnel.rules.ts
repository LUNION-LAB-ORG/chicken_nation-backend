import { scopeDuCache, type AuteurCache } from 'src/modules/order/interceptors/user-scoped-cache.interceptor';

/**
 * Correction de l'adresse d'un client par le personnel (call center, siège).
 *
 * Le client se trompe souvent de point : le livreur et Turbo suivent le POINT,
 * pas le texte. Le personnel corrige donc d'abord le point, le nom et le texte
 * suivent.
 */

/**
 * Cadre large de la Côte d'Ivoire (le pays tient entre 4,3° et 10,8° de
 * latitude nord, 8,6° et 2,5° de longitude ouest), avec une marge.
 *
 * Il ne dit pas si l'on livre au point, seulement que le point n'est pas
 * absurde : 0,0 (au large du Gabon) arrivait quand une coordonnée manquait,
 * et une latitude et une longitude inversées tombent en plein désert.
 */
const CADRE_COTE_IVOIRE = { latMin: 4, latMax: 11, lngMin: -9, lngMax: -2 };

/** La raison de refuser ce point, ou null s'il est acceptable. */
export function refusPointAdresse(latitude: unknown, longitude: unknown): string | null {
  if (typeof latitude !== 'number' || typeof longitude !== 'number') {
    return "Le point de l'adresse est incomplet.";
  }
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) {
    return "Le point de l'adresse est incomplet.";
  }
  const c = CADRE_COTE_IVOIRE;
  if (latitude < c.latMin || latitude > c.latMax || longitude < c.lngMin || longitude > c.lngMax) {
    return "Le point doit être en Côte d'Ivoire.";
  }
  return null;
}

export type ModificationAdresse = {
  title?: string;
  address?: string;
  street?: string;
  city?: string;
  latitude?: number;
  longitude?: number;
};

/**
 * Les seuls champs que le personnel écrit, et seulement ceux reçus.
 *
 * Liste BLANCHE : jamais `customer_id` (une adresse ne change pas de client),
 * jamais d'identifiant ni de date venus du corps.
 */
export function champsAdresseModifiables(corps: Record<string, unknown>): ModificationAdresse {
  const champs: ModificationAdresse = {};
  for (const cle of ['title', 'address', 'street', 'city'] as const) {
    if (typeof corps[cle] === 'string') champs[cle] = corps[cle] as string;
  }
  for (const cle of ['latitude', 'longitude'] as const) {
    if (typeof corps[cle] === 'number') champs[cle] = corps[cle] as number;
  }
  return champs;
}

/**
 * Rôles du siège qui ouvrent une fiche client sans restaurant : leurs entrées
 * de cache sont effacées à chaque modification, en plus de celle de l'auteur.
 */
const ROLES_SIEGE_FICHE_CLIENT = ['ADMIN', 'CALL_CENTER', 'MARKETING', 'COMPTABLE'];

/**
 * Les clés de cache de `GET /customer/:id` qu'une modification rend fausses.
 *
 * La fiche est gardée deux minutes, une entrée par rôle et par restaurant.
 * Effacer l'URL seule ne touchait AUCUNE entrée : après « Enregistrer », le
 * back-office relisait la fiche et recevait l'ancienne adresse.
 *
 * Les comptes d'un restaurant (gérants) gardent au plus deux minutes la
 * version précédente : leurs restaurants ne sont pas connus ici.
 */
export function clesCacheFicheClient(customerId: string, auteur?: AuteurCache): string[] {
  const url = `/api/v1/customer/${customerId}`;
  const scopes = new Set<string>(
    ROLES_SIEGE_FICHE_CLIENT.map((role) => scopeDuCache({ type: 'BACKOFFICE', restaurant_id: null, role })),
  );
  if (auteur) scopes.add(scopeDuCache(auteur));
  return [...scopes].map((scope) => `${url}::${scope}`);
}
