import { EntityStatus, OrderChannel, OrderStatus, OrderType, PaymentMethod, Prisma } from '@prisma/client';

/**
 * PAIEMENT EN LIGNE BLOQUÉ : LA COMMANDE EST QUAND MÊME ENREGISTRÉE (30/11).
 *
 * Paiement en ligne coupé, prestataire pas encore réglé, appli trop ancienne
 * pour le prestataire choisi : le client ne peut pas payer. Avant, sa commande
 * était refusée sans laisser de trace et le client était perdu. Elle est
 * maintenant enregistrée comme un panier non payé (un brouillon,
 * `brouillons.rules.ts`) : elle sonne dans « À relancer » et le centre
 * d'appels rappelle le client. Le client, lui, lit seulement que le service
 * de paiement est indisponible.
 *
 * Le client garde son panier et appuie souvent plusieurs fois sur « Payer » :
 * le même panier n'est enregistré qu'une fois (`dejaEnregistre`).
 */

/** Code joint au refus : la commande est enregistrée, seul le paiement manque. */
export const CODE_PAIEMENT_INDISPONIBLE = 'PAIEMENT_INDISPONIBLE';

/** Durée pendant laquelle un même panier bloqué n'est pas enregistré de nouveau. */
export const MEME_PANIER_MINUTES = 30;

/** Combien de paniers récents du client sont comparés. */
export const PANIERS_COMPARES = 5;

export interface LignePanier {
  dish_id: string;
  quantity?: number | null;
}

/** Panier non payé déjà en base, tel que le lit `PANIER_RECENT_SELECT`. */
export interface PanierLu {
  /** Adresse telle qu'elle est en base : le texte JSON envoyé par le client, ou l'objet. */
  address?: unknown;
  order_items: LignePanier[];
  /** Ignoré par le centre d'appels : il ne sonne plus, un nouvel essai doit sonner. */
  relance?: { ignore_le: Date | null } | null;
}

export const PANIER_RECENT_SELECT = {
  id: true,
  reference: true,
  address: true,
  order_items: { select: { dish_id: true, quantity: true } },
  relance: { select: { ignore_le: true } },
} satisfies Prisma.OrderSelect;

/**
 * Contenu d'un panier : chaque plat et sa quantité, sans tenir compte de
 * l'ordre ni du découpage en lignes (deux lignes du même plat valent une
 * ligne de quantité 2).
 */
export function signaturePanier(lignes: LignePanier[] | null | undefined): string {
  const quantites = new Map<string, number>();
  for (const ligne of lignes ?? []) {
    const quantite = Number(ligne.quantity);
    quantites.set(ligne.dish_id, (quantites.get(ligne.dish_id) ?? 0) + (Number.isFinite(quantite) && quantite > 0 ? quantite : 1));
  }
  return [...quantites.entries()]
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([plat, quantite]) => `${plat}x${quantite}`)
    .join('|');
}

/**
 * Lieu d'une livraison : le point et le texte de l'adresse. Le nom donné à
 * l'adresse (« Maison ») n'y change rien. Illisible : le texte brut.
 */
export function cleAdresse(adresse: unknown): string {
  let lue: unknown = adresse;
  if (typeof adresse === 'string') {
    try {
      lue = JSON.parse(adresse);
    } catch {
      return adresse.trim();
    }
  }
  if (!lue || typeof lue !== 'object') return lue === null || lue === undefined ? '' : String(lue);
  const { latitude, longitude, address } = lue as { latitude?: unknown; longitude?: unknown; address?: unknown };
  return [latitude, longitude, address].map((v) => (v === null || v === undefined ? '' : String(v).trim())).join('|');
}

/**
 * Paniers non payés récents du client qui peuvent être le même que celui
 * qu'il envoie : même canal, même type, même restaurant quand le client le
 * choisit (retrait, sur place). En livraison c'est le serveur qui l'affecte :
 * l'adresse est comparée ensuite (`dejaEnregistre`).
 */
export function paniersRecentsWhere(params: {
  customer_id: string;
  canal: OrderChannel;
  type: OrderType;
  restaurant_id?: string | null;
  maintenant: Date;
}): Prisma.OrderWhereInput {
  return {
    customer_id: params.customer_id,
    channel: params.canal,
    type: params.type,
    auto: true,
    status: OrderStatus.PENDING,
    paied: false,
    payment_method: PaymentMethod.ONLINE,
    entity_status: EntityStatus.ACTIVE,
    created_at: { gte: new Date(params.maintenant.getTime() - MEME_PANIER_MINUTES * 60_000) },
    ...(params.type !== OrderType.DELIVERY && params.restaurant_id ? { restaurant_id: params.restaurant_id } : {}),
  };
}

/**
 * Le panier envoyé est-il déjà enregistré ? Mêmes plats et mêmes quantités,
 * même adresse pour une livraison, et pas ignoré par le centre d'appels.
 * Rend le panier trouvé, sinon null.
 */
export function dejaEnregistre<T extends PanierLu>(
  demande: { type: OrderType | string; lignes: LignePanier[]; adresse?: unknown },
  recents: T[],
): T | null {
  const signature = signaturePanier(demande.lignes);
  return (
    recents.find(
      (panier) =>
        !panier.relance?.ignore_le &&
        signaturePanier(panier.order_items) === signature &&
        (demande.type !== OrderType.DELIVERY || cleAdresse(panier.address) === cleAdresse(demande.adresse)),
    ) ?? null
  );
}
