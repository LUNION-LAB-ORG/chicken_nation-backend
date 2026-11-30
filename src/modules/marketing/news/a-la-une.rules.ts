import { DeliveryOfferType, DiscountType, DishAudience, NewsOfferType, NewsPlacement, TargetType } from '@prisma/client';
import { format } from 'date-fns';
import { fr } from 'date-fns/locale';
import { audiencesDeLOffre, lirePaliersPrix } from 'src/modules/delivery-offer/services/delivery-offer.service';

/**
 * VITRINE « À LA UNE » (30/11). Règles pures, sans base ni horloge.
 *
 * Une MISE EN AVANT est une nouveauté (`News`) qui désigne une offre existante
 * (code promo public, offre de livraison, plats en promotion, jeu) ou aucune,
 * et dit où s'afficher : bannière d'accueil, bloc « Offres du moment », bandeau
 * à compte à rebours, fenêtre à l'ouverture, pastille sur les plats.
 *
 * Elle ne porte AUCUNE règle de remise. La période, la cible et les conditions
 * sont lues sur l'offre désignée, à l'endroit où elle se règle déjà. Quand
 * l'offre finit ou est coupée, la mise en avant s'éteint seule.
 *
 * L'appli et le site lisent la même liste (`GET /marketing/a-la-une`). Les
 * textes des conditions sont écrits ICI, une seule fois, pour qu'ils disent
 * partout la même chose que le back-office.
 */

const MOINS = '−';
const INSECABLE = ' ';
const BOUTON_PAR_DEFAUT = "Voir l'offre";
const BOUTON_ANNONCE = 'Découvrir';

/** Offres lues par l'appli et le site : même canal que leurs commandes (`canalDesOffres`). */
const CANAUX_VITRINE = ['APP', 'BOTH'];

// ---------------------------------------------------------------------------
// Ce qui est lu en base
// ---------------------------------------------------------------------------

export interface CodePromoLu {
  id: string;
  code: string;
  description: string | null;
  discount_type: DiscountType;
  discount_value: number;
  min_order_amount: number | null;
  max_discount_amount: number | null;
  max_usage: number | null;
  max_usage_per_user: number | null;
  usage_count: number;
  start_date: Date;
  expiration_date: Date;
  is_active: boolean;
  is_public: boolean;
  entity_status: string;
  restaurant_ids: string[];
  target_type: TargetType;
  promo_code_targeted_dishes?: { dish_id: string }[];
  promo_code_targeted_categories?: { category_id: string }[];
}

export interface OffreLivraisonLue {
  id: string;
  name: string;
  description: string | null;
  type: DeliveryOfferType;
  value: number;
  price_tiers: unknown;
  min_order_amount: number | null;
  channel: string;
  restaurant_ids: string[];
  target_standard: boolean;
  target_premium: boolean;
  target_gold: boolean;
  target_etudiant: boolean;
  dish_ids: string[];
  category_ids: string[];
  days_of_week: string[];
  time_start: string | null;
  time_end: string | null;
  start_date: Date;
  expiration_date: Date;
  max_usage: number | null;
  max_usage_per_user: number | null;
  usage_count: number;
  is_active: boolean;
  entity_status: string;
}

export interface NouveauteLue {
  id: string;
  title: string;
  content: string | null;
  imageUrl: string | null;
  illustrationUrl: string | null;
  popupImageUrl: string | null;
  link: string | null;
  isActive: boolean;
  createdAt: Date;
  offerType: NewsOfferType;
  promoCode?: CodePromoLu | null;
  deliveryOffer?: OffreLivraisonLue | null;
  placements: NewsPlacement[];
  buttonLabel: string | null;
  startsAt: Date | null;
  endsAt: Date | null;
  audiences: DishAudience[];
  backgroundColor: string | null;
  textColor: string | null;
}

/** Ce qui ne se lit pas sur la mise en avant : l'instant, le client, l'état du menu et du jeu. */
export interface ContexteVitrine {
  maintenant: Date;
  /** Audiences du client, même règle que les menus. Invité : aucune. */
  audiences: DishAudience[];
  /** Codes promo que ce client a déjà utilisés autant de fois qu'il le peut. */
  codesEpuises?: ReadonlySet<string>;
  /** Au moins un plat est en promotion. */
  platsEnPromotion: boolean;
  /** Jeu Combo ouvert en ce moment. */
  jeu: { id: string; title: string; ends_at: Date } | null;
}

// ---------------------------------------------------------------------------
// Ce qui est rendu à l'appli et au site
// ---------------------------------------------------------------------------

export interface OffreAffichee {
  type: Exclude<NewsOfferType, 'NONE'>;
  id: string | null;
  nom: string | null;
  /** Texte court de la pastille : « −20 % », « −500 F », « Livraison offerte ». */
  pastille: string;
  /** Code à copier : code promo public seulement. */
  code: string | null;
  /** Minimum de commande, en francs. */
  minimum: number | null;
  /** Conditions, prêtes à afficher, une par ligne. */
  conditions: string[];
  /** Vrai : tout le menu. Faux : les plats et catégories listés. */
  tout_le_menu: boolean;
  plats: string[];
  categories: string[];
  restaurants: string[];
}

export interface MiseEnAvant {
  id: string;
  titre: string;
  phrase: string | null;
  /** Bannière d'accueil (2,5 pour 1), envoyée depuis le back-office. */
  image: string | null;
  /** Illustration de la page de l'offre et du bloc « Offres du moment ». */
  illustration: string | null;
  /** Photo de la fenêtre d'annonce ; absente : la bannière en tient lieu. */
  image_fenetre: string | null;
  lien: string | null;
  bouton: string;
  couleurs: { fond: string | null; texte: string | null };
  emplacements: NewsPlacement[];
  /** Début et fin de ce qui est annoncé (ISO), ou null sans date. Le compte à rebours suit `fin`. */
  debut: string | null;
  fin: string | null;
  /**
   * L'offre s'applique à cet instant. Faux pour une offre de livraison hors de
   * ses jours ou de ses heures : elle reste annoncée, sans compte à rebours.
   */
  en_cours: boolean;
  offre: OffreAffichee | null;
}

// ---------------------------------------------------------------------------
// Écriture des montants et des dates
// ---------------------------------------------------------------------------

/** « 5 000 F » : milliers séparés par une espace insécable. */
export function francs(montant: number): string {
  const entier = Math.round(Number(montant) || 0);
  return `${String(entier).replace(/\B(?=(\d{3})+(?!\d))/g, INSECABLE)}${INSECABLE}F`;
}

/** « 20 » ou « 12,5 », sans zéro inutile. */
const nombre = (valeur: number): string => String(Math.round(valeur * 10) / 10).replace('.', ',');

const pourCent = (valeur: number): string => `${nombre(valeur)}${INSECABLE}%`;

/** « Jusqu'au dimanche 29 novembre, 23:59 » (heure du serveur, celle d'Abidjan). */
export function ligneFin(fin: Date): string {
  return `Jusqu'au ${format(fin, "EEEE d MMMM, HH:mm", { locale: fr })}`;
}

// ---------------------------------------------------------------------------
// Code promo
// ---------------------------------------------------------------------------

export function pastilleCodePromo(code: Pick<CodePromoLu, 'discount_type' | 'discount_value'>): string {
  return code.discount_type === DiscountType.PERCENTAGE
    ? `${MOINS}${pourCent(code.discount_value)}`
    : `${MOINS}${francs(code.discount_value)}`;
}

/**
 * Ce que le CLIENT lit d'un code promo (tri demandé le 30/11) : seulement ce
 * qui l'aide à en profiter, le minimum de commande, ce sur quoi il porte, où,
 * et jusqu'à quand. Le plafond de la remise et le nombre d'utilisations par
 * client sont des réglages de gestion : ils restent au back-office.
 */
export function conditionsCodePromo(code: CodePromoLu): string[] {
  const lignes: string[] = [];
  if (code.min_order_amount && code.min_order_amount > 0) {
    lignes.push(`Minimum de commande${INSECABLE}: ${francs(code.min_order_amount)}`);
  }
  if (code.target_type === TargetType.SPECIFIC_PRODUCTS) lignes.push('Sur une sélection de plats');
  if (code.target_type === TargetType.CATEGORIES) lignes.push('Sur une sélection de catégories');
  if (code.restaurant_ids.length > 0) lignes.push('Dans les restaurants participants');
  lignes.push(ligneFin(code.expiration_date));
  return lignes;
}

// ---------------------------------------------------------------------------
// Offre de livraison
// ---------------------------------------------------------------------------

const JOURS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'] as const;
const JOURS_FR: Record<string, string> = {
  monday: 'lundi',
  tuesday: 'mardi',
  wednesday: 'mercredi',
  thursday: 'jeudi',
  friday: 'vendredi',
  saturday: 'samedi',
  sunday: 'dimanche',
};
/** Ordre d'écriture : la semaine commence le lundi. */
const ORDRE_SEMAINE = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export function pastilleOffreLivraison(offre: Pick<OffreLivraisonLue, 'type' | 'value' | 'price_tiers'>): string {
  switch (offre.type) {
    case DeliveryOfferType.FREE_DELIVERY:
      return 'Livraison offerte';
    case DeliveryOfferType.PERCENTAGE:
      return offre.value >= 100 ? 'Livraison offerte' : `Livraison ${MOINS}${pourCent(offre.value)}`;
    case DeliveryOfferType.FIXED_AMOUNT:
      return `Livraison ${MOINS}${francs(offre.value)}`;
    case DeliveryOfferType.FIXED_PRICE: {
      const paliers = lirePaliersPrix(offre.price_tiers);
      // Sans palier, un prix à 0 n'en est pas un (`prixImpose`) : rien à promettre.
      const prix = paliers.length > 0 ? Math.min(...paliers.map((p) => p.price)) : offre.value;
      if (paliers.length > 0 && prix === 0) return 'Livraison offerte';
      if (!(prix > 0)) return 'Offre de livraison';
      return paliers.length > 1 ? `Livraison dès ${francs(prix)}` : `Livraison à ${francs(prix)}`;
    }
    default:
      return 'Offre de livraison';
  }
}

/** « le samedi et le dimanche », dans l'ordre de la semaine. */
function listeJours(jours: string[]): string {
  const noms = ORDRE_SEMAINE.filter((j) => jours.includes(j)).map((j) => `le ${JOURS_FR[j]}`);
  if (noms.length <= 1) return noms.join('');
  return `${noms.slice(0, -1).join(', ')} et ${noms[noms.length - 1]}`;
}

const majuscule = (texte: string): string => texte.charAt(0).toUpperCase() + texte.slice(1);

/** Ce que le client lit d'une offre de livraison : même tri que pour un code promo. */
export function conditionsOffreLivraison(offre: OffreLivraisonLue): string[] {
  const lignes: string[] = [];
  if (offre.min_order_amount && offre.min_order_amount > 0) {
    lignes.push(`Dès ${francs(offre.min_order_amount)} de commande`);
  }
  if (offre.type === DeliveryOfferType.FIXED_PRICE) {
    const paliers = lirePaliersPrix(offre.price_tiers);
    if (paliers.length === 1) lignes.push(`Jusqu'à ${nombre(paliers[0].max_km)}${INSECABLE}km`);
    if (paliers.length > 1) {
      lignes.push(
        paliers
          .map((p) => `jusqu'à ${nombre(p.max_km)}${INSECABLE}km${INSECABLE}: ${p.price === 0 ? 'offerte' : francs(p.price)}`)
          .join(', ')
          .replace(/^j/, 'J'),
      );
    }
  }
  if (offre.dish_ids.length > 0 || offre.category_ids.length > 0) {
    lignes.push('Avec un plat de la sélection dans le panier');
  }
  if (offre.restaurant_ids.length > 0) lignes.push('Dans les restaurants participants');
  const jours = offre.days_of_week.map((j) => j.toLowerCase()).filter((j) => j in JOURS_FR);
  if (jours.length > 0 && jours.length < 7) lignes.push(majuscule(listeJours(jours)));
  if (offre.time_start && offre.time_end) lignes.push(`De ${offre.time_start} à ${offre.time_end}`);
  lignes.push(ligneFin(offre.expiration_date));
  return lignes;
}

/**
 * Ce que dit la jauge du panier d'une offre de livraison que le panier
 * n'atteint pas encore : ce qu'il reste à ajouter, et ce que la livraison
 * coûtera alors.
 */
export function phraseOffreProche(manque: number, montant: number): string {
  return montant <= 0
    ? `Encore ${francs(manque)} pour la livraison offerte`
    : `Encore ${francs(manque)} pour une livraison à ${francs(montant)}`;
}

const minutes = (hhmm: string): number => {
  const [h, m] = hhmm.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
};

/** Ce jour à cette heure, dans l'horloge du serveur. */
function aLHeure(jour: Date, hhmm: string, decalageJours = 0): Date {
  const d = new Date(jour);
  d.setDate(d.getDate() + decalageJours);
  d.setHours(Math.floor(minutes(hhmm) / 60), minutes(hhmm) % 60, 59, 0);
  return d;
}

/**
 * Jours et heures d'une offre de livraison : s'applique-t-elle à cet instant,
 * et jusqu'à quand sans interruption ? MÊME lecture que le calcul des frais
 * (`DeliveryOfferService.findApplicableOffer`) : le jour est celui de
 * l'instant, une plage qui passe minuit (22:00 à 02:00) vaut avant et après.
 * `fin` nul : aucune interruption d'ici la fin de l'offre.
 */
export function creneauLivraison(
  offre: Pick<OffreLivraisonLue, 'days_of_week' | 'time_start' | 'time_end'>,
  maintenant: Date,
): { enCours: boolean; fin: Date | null } {
  const jours = offre.days_of_week.map((j) => j.toLowerCase());
  const jourActif = (d: Date) => jours.length === 0 || jours.includes(JOURS[d.getDay()]);

  if (offre.time_start && offre.time_end) {
    const debut = minutes(offre.time_start);
    const fin = minutes(offre.time_end);
    const instant = maintenant.getHours() * 60 + maintenant.getMinutes();
    const dansLaPlage = debut <= fin ? instant >= debut && instant <= fin : instant >= debut || instant <= fin;
    if (!jourActif(maintenant) || !dansLaPlage) return { enCours: false, fin: null };
    // Plage qui passe minuit, vue avant minuit : elle finit le lendemain.
    const lendemain = debut > fin && instant >= debut;
    return { enCours: true, fin: aLHeure(maintenant, offre.time_end, lendemain ? 1 : 0) };
  }

  if (!jourActif(maintenant)) return { enCours: false, fin: null };
  if (jours.length === 0) return { enCours: true, fin: null };
  // Certains jours seulement : jusqu'à la fin du dernier jour d'affilée.
  for (let decalage = 1; decalage <= 7; decalage += 1) {
    const jour = new Date(maintenant);
    jour.setDate(jour.getDate() + decalage);
    if (!jourActif(jour)) {
      const veille = new Date(maintenant);
      veille.setDate(veille.getDate() + decalage - 1);
      veille.setHours(23, 59, 59, 0);
      return { enCours: true, fin: veille };
    }
  }
  return { enCours: true, fin: null };
}

// ---------------------------------------------------------------------------
// La mise en avant
// ---------------------------------------------------------------------------

const dansLaPeriode = (debut: Date | null, fin: Date | null, maintenant: Date): boolean =>
  (!debut || debut.getTime() <= maintenant.getTime()) && (!fin || fin.getTime() >= maintenant.getTime());

const laPlusProche = (...dates: (Date | null | undefined)[]): Date | null => {
  const connues = dates.filter((d): d is Date => !!d);
  return connues.length ? new Date(Math.min(...connues.map((d) => d.getTime()))) : null;
};

const sansDoublon = (liste: string[]): string[] => [...new Set(liste)];

/** Offre annoncée et sa période, ou `null` si elle n'est pas à montrer à cet instant. */
function lireOffre(
  n: NouveauteLue,
  ctx: ContexteVitrine,
): { offre: OffreAffichee | null; debut: Date | null; fin: Date | null; enCours: boolean } | null {
  switch (n.offerType) {
    case NewsOfferType.PROMO_CODE: {
      const code = n.promoCode;
      if (!code || !code.is_public || !code.is_active || code.entity_status !== 'ACTIVE') return null;
      if (!dansLaPeriode(code.start_date, code.expiration_date, ctx.maintenant)) return null;
      if (code.max_usage && code.usage_count >= code.max_usage) return null;
      if (ctx.codesEpuises?.has(code.id)) return null;
      const plats = sansDoublon((code.promo_code_targeted_dishes ?? []).map((p) => p.dish_id));
      const categories = sansDoublon((code.promo_code_targeted_categories ?? []).map((c) => c.category_id));
      return {
        debut: code.start_date,
        fin: code.expiration_date,
        enCours: true,
        offre: {
          type: NewsOfferType.PROMO_CODE,
          id: code.id,
          nom: code.description?.trim() || null,
          pastille: pastilleCodePromo(code),
          code: code.code,
          minimum: code.min_order_amount && code.min_order_amount > 0 ? code.min_order_amount : null,
          conditions: conditionsCodePromo(code),
          tout_le_menu: code.target_type === TargetType.ALL_PRODUCTS,
          plats: code.target_type === TargetType.SPECIFIC_PRODUCTS ? plats : [],
          categories: code.target_type === TargetType.CATEGORIES ? categories : [],
          restaurants: code.restaurant_ids,
        },
      };
    }

    case NewsOfferType.DELIVERY_OFFER: {
      const offre = n.deliveryOffer;
      if (!offre || !offre.is_active || offre.entity_status !== 'ACTIVE') return null;
      if (!CANAUX_VITRINE.includes(offre.channel)) return null;
      if (!dansLaPeriode(offre.start_date, offre.expiration_date, ctx.maintenant)) return null;
      if (offre.max_usage && offre.usage_count >= offre.max_usage) return null;
      // Offre réservée (niveaux, étudiants) : annoncée à ses seuls bénéficiaires.
      const cibles = audiencesDeLOffre(offre);
      if (cibles.length > 0 && !ctx.audiences.some((a) => cibles.includes(a))) return null;
      const creneau = creneauLivraison(offre, ctx.maintenant);
      return {
        debut: offre.start_date,
        fin: laPlusProche(creneau.fin, offre.expiration_date),
        enCours: creneau.enCours,
        offre: {
          type: NewsOfferType.DELIVERY_OFFER,
          id: offre.id,
          nom: offre.name,
          pastille: pastilleOffreLivraison(offre),
          code: null,
          minimum: offre.min_order_amount && offre.min_order_amount > 0 ? offre.min_order_amount : null,
          conditions: conditionsOffreLivraison(offre),
          tout_le_menu: offre.dish_ids.length === 0 && offre.category_ids.length === 0,
          plats: offre.dish_ids,
          categories: offre.category_ids,
          restaurants: offre.restaurant_ids,
        },
      };
    }

    case NewsOfferType.DISH_PROMOTIONS:
      if (!ctx.platsEnPromotion) return null;
      return {
        debut: null,
        fin: null,
        enCours: true,
        offre: {
          type: NewsOfferType.DISH_PROMOTIONS,
          id: null,
          nom: null,
          pastille: 'Promo',
          code: null,
          minimum: null,
          conditions: [],
          // Les plats concernés sont ceux qui sont en promotion : l'appli et le
          // site les reconnaissent à leur prix réduit.
          tout_le_menu: false,
          plats: [],
          categories: [],
          restaurants: [],
        },
      };

    case NewsOfferType.GAME:
      if (!ctx.jeu || ctx.jeu.ends_at.getTime() < ctx.maintenant.getTime()) return null;
      return {
        debut: null,
        fin: ctx.jeu.ends_at,
        enCours: true,
        offre: {
          type: NewsOfferType.GAME,
          id: ctx.jeu.id,
          nom: ctx.jeu.title,
          pastille: 'Jeu',
          code: null,
          minimum: null,
          conditions: [ligneFin(ctx.jeu.ends_at)],
          tout_le_menu: false,
          plats: [],
          categories: [],
          restaurants: [],
        },
      };

    default:
      return { offre: null, debut: null, fin: null, enCours: true };
  }
}

/**
 * La mise en avant telle que l'appli et le site l'affichent, ou `null` si
 * elle n'est pas à montrer : non publiée, hors de sa période, pas pour ce
 * client, ou offre finie, coupée, épuisée.
 */
export function versMiseEnAvant(n: NouveauteLue, ctx: ContexteVitrine): MiseEnAvant | null {
  if (!n.isActive) return null;
  if (!dansLaPeriode(n.startsAt, n.endsAt, ctx.maintenant)) return null;
  if (n.audiences.length > 0 && !ctx.audiences.some((a) => n.audiences.includes(a))) return null;

  const lue = lireOffre(n, ctx);
  if (!lue) return null;

  const debut = n.startsAt && lue.debut ? (n.startsAt > lue.debut ? n.startsAt : lue.debut) : (n.startsAt ?? lue.debut);
  const fin = laPlusProche(lue.fin, n.endsAt);
  const lien = n.link?.trim() || null;
  return {
    id: n.id,
    titre: n.title,
    phrase: n.content?.trim() || null,
    image: n.imageUrl,
    illustration: n.illustrationUrl,
    image_fenetre: n.popupImageUrl ?? n.imageUrl,
    lien,
    bouton: n.buttonLabel?.trim() || (lue.offre ? BOUTON_PAR_DEFAUT : BOUTON_ANNONCE),
    couleurs: { fond: n.backgroundColor, texte: n.textColor },
    emplacements: n.placements,
    debut: debut ? debut.toISOString() : null,
    fin: fin ? fin.toISOString() : null,
    en_cours: lue.enCours,
    offre: lue.offre,
  };
}

/**
 * Les mises en avant à montrer, celle qui finit le plus tôt en premier (un
 * seul bandeau à la fois : le premier de la liste), puis les plus récentes.
 */
export function composerVitrine(nouveautes: NouveauteLue[], ctx: ContexteVitrine): MiseEnAvant[] {
  const visibles: { mise: MiseEnAvant; creee: number }[] = [];
  for (const n of nouveautes) {
    const mise = versMiseEnAvant(n, ctx);
    if (mise) visibles.push({ mise, creee: n.createdAt.getTime() });
  }
  const echeance = (m: MiseEnAvant) => (m.fin ? new Date(m.fin).getTime() : Number.POSITIVE_INFINITY);
  return visibles
    .sort((a, b) => echeance(a.mise) - echeance(b.mise) || b.creee - a.creee)
    .map((v) => v.mise);
}

// ---------------------------------------------------------------------------
// Saisie au back-office
// ---------------------------------------------------------------------------

export const EMPLACEMENTS = Object.values(NewsPlacement);

/** Emplacements lus d'un formulaire (liste, texte « A,B » ou JSON) ; inconnus et doublons écartés. */
export function lireEmplacements(brut: unknown): NewsPlacement[] | undefined {
  if (brut === undefined || brut === null) return undefined;
  let source: unknown = brut;
  if (typeof brut === 'string') {
    const texte = brut.trim();
    if (texte.startsWith('[')) {
      try {
        source = JSON.parse(texte);
      } catch {
        source = [];
      }
    } else {
      source = texte ? texte.split(',') : [];
    }
  }
  if (!Array.isArray(source)) return [];
  const connus = new Set<string>(EMPLACEMENTS);
  return [
    ...new Set(
      source
        .map((v) => (typeof v === 'string' ? v.trim() : ''))
        .filter((v): v is NewsPlacement => connus.has(v)),
    ),
  ];
}

/** Couleur « #RRGGBB » ou rien. */
export function lireCouleur(brut: unknown): string | null {
  if (typeof brut !== 'string') return null;
  const texte = brut.trim();
  return /^#[0-9a-fA-F]{6}$/.test(texte) ? texte.toUpperCase() : null;
}

/** Ce que la mise en avant garde de ses liens selon le type d'offre choisi. */
export function liensDeLOffre(
  type: NewsOfferType,
  ids: { promoCodeId?: string | null; deliveryOfferId?: string | null },
): { promoCodeId: string | null; deliveryOfferId: string | null } {
  return {
    promoCodeId: type === NewsOfferType.PROMO_CODE ? (ids.promoCodeId ?? null) : null,
    deliveryOfferId: type === NewsOfferType.DELIVERY_OFFER ? (ids.deliveryOfferId ?? null) : null,
  };
}
