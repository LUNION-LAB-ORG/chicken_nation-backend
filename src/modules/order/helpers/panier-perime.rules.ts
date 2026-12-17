/**
 * PANIER PAYABLE LE JOUR MÊME (17/12/2026).
 *
 * Les prix d'une commande sont figés à sa création. Un panier de l'application
 * ou du site laissé impayé restait pourtant payable sans limite de temps : le
 * 16/12, ORD-260927-81402 a été payée 4 500 F pour une BOX 2K26 PRO affichée
 * 6 500 F, au prix de son panier du 27/09. Neuf paniers payés plus d'un jour
 * après leur création depuis le 01/10, dont six en dessous des prix du jour.
 *
 * Décision du 17/12 : un panier impayé ne se paie que le jour où il a été
 * préparé, jusqu'à minuit à Abidjan. Au-delà, le client refait sa commande et
 * le serveur la reprend aux prix, frais de livraison et disponibilités du jour.
 *
 * Le refus se fait AVANT le paiement (lancement Paystack) : le client n'a
 * encore rien déboursé. La reprise d'un panier par le centre d'appels n'est
 * pas concernée, elle recalcule ses articles au prix de la carte.
 */

const FUSEAU = 'Africa/Abidjan';

export const CODE_PANIER_PERIME = 'PANIER_PERIME';

/** Jour civil à Abidjan, `AAAA-MM-JJ`. */
function jourAbidjan(instant: Date): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: FUSEAU,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(instant);
}

/** Vrai quand le panier n'a pas été préparé le même jour, à Abidjan. */
export function panierPerime(prepareLe: Date, maintenant: Date = new Date()): boolean {
  return jourAbidjan(prepareLe) !== jourAbidjan(maintenant);
}

/** « Cette commande date du 27/09 : … » (l'année seulement si elle diffère). */
export function messagePanierPerime(prepareLe: Date, maintenant: Date = new Date()): string {
  const [annee, mois, jour] = jourAbidjan(prepareLe).split('-');
  const memeAnnee = annee === jourAbidjan(maintenant).slice(0, 4);
  const date = memeAnnee ? `${jour}/${mois}` : `${jour}/${mois}/${annee}`;
  return `Cette commande date du ${date} : les prix ont pu changer. Refaites-la depuis le menu.`;
}
