/**
 * VITRINE « À LA UNE » (30/11) : ce qui se montre, à qui, jusqu'à quand, et
 * avec quels mots. Données fictives ; les dates sont écrites dans l'horloge
 * de la machine, comme le fait le calcul des frais de livraison.
 */
import { DeliveryOfferType, DiscountType, DishAudience, NewsOfferType, NewsPlacement, TargetType } from '@prisma/client';
import {
  CodePromoLu,
  ContexteVitrine,
  NouveauteLue,
  OffreLivraisonLue,
  composerVitrine,
  conditionsCodePromo,
  conditionsOffreLivraison,
  creneauLivraison,
  francs,
  liensDeLOffre,
  lireCouleur,
  lireEmplacements,
  pastilleCodePromo,
  pastilleOffreLivraison,
  phraseOffreProche,
  versMiseEnAvant,
} from './a-la-une.rules';

/** Espaces insécables lues comme des espaces, pour comparer des phrases. */
const lisible = (texte: string) => texte.replace(/ /g, ' ');
const lisibles = (lignes: string[]) => lignes.map(lisible);

// Samedi 28 novembre 2026, midi.
const SAMEDI_MIDI = new Date(2026, 10, 28, 12, 0, 0);
const le = (jour: number, heure = 0, minute = 0) => new Date(2026, 10, jour, heure, minute, 0);

const code = (surcharge: Partial<CodePromoLu> = {}): CodePromoLu => ({
  id: 'code-1',
  code: 'NATION20',
  description: null,
  discount_type: DiscountType.PERCENTAGE,
  discount_value: 20,
  min_order_amount: 5000,
  max_discount_amount: 3000,
  max_usage: null,
  max_usage_per_user: 1,
  usage_count: 0,
  start_date: le(20),
  expiration_date: le(29, 23, 59),
  is_active: true,
  is_public: true,
  entity_status: 'ACTIVE',
  restaurant_ids: [],
  target_type: TargetType.ALL_PRODUCTS,
  promo_code_targeted_dishes: [],
  promo_code_targeted_categories: [],
  ...surcharge,
});

const livraison = (surcharge: Partial<OffreLivraisonLue> = {}): OffreLivraisonLue => ({
  id: 'offre-1',
  name: 'Livraison week-end',
  description: null,
  type: DeliveryOfferType.FREE_DELIVERY,
  value: 0,
  price_tiers: null,
  min_order_amount: 8000,
  channel: 'BOTH',
  restaurant_ids: [],
  target_standard: false,
  target_premium: false,
  target_gold: false,
  target_etudiant: false,
  dish_ids: [],
  category_ids: [],
  days_of_week: [],
  time_start: null,
  time_end: null,
  start_date: le(20),
  expiration_date: le(29, 23, 59),
  max_usage: null,
  max_usage_per_user: 0,
  usage_count: 0,
  is_active: true,
  entity_status: 'ACTIVE',
  ...surcharge,
});

const nouveaute = (surcharge: Partial<NouveauteLue> = {}): NouveauteLue => ({
  id: 'nouveaute-1',
  title: 'WEEK-END NATION',
  content: '20 % sur tout votre panier.',
  imageUrl: 'chicken-nation/news/banniere.jpg',
  illustrationUrl: null,
  popupImageUrl: null,
  link: null,
  isActive: true,
  createdAt: le(20),
  offerType: NewsOfferType.NONE,
  promoCode: null,
  deliveryOffer: null,
  placements: [NewsPlacement.BANNER],
  buttonLabel: null,
  startsAt: null,
  endsAt: null,
  audiences: [],
  backgroundColor: null,
  textColor: null,
  ...surcharge,
});

const ctx = (surcharge: Partial<ContexteVitrine> = {}): ContexteVitrine => ({
  maintenant: SAMEDI_MIDI,
  audiences: [],
  platsEnPromotion: false,
  jeu: null,
  ...surcharge,
});

const avecCode = (surchargeCode: Partial<CodePromoLu> = {}, surcharge: Partial<NouveauteLue> = {}) =>
  nouveaute({ offerType: NewsOfferType.PROMO_CODE, promoCode: code(surchargeCode), ...surcharge });
const avecLivraison = (surchargeOffre: Partial<OffreLivraisonLue> = {}, surcharge: Partial<NouveauteLue> = {}) =>
  nouveaute({ offerType: NewsOfferType.DELIVERY_OFFER, deliveryOffer: livraison(surchargeOffre), ...surcharge });

describe('écriture des montants', () => {
  it('milliers séparés, franc collé par une espace insécable', () => {
    expect(francs(5000)).toBe('5 000 F');
    expect(lisible(francs(1250000))).toBe('1 250 000 F');
    expect(lisible(francs(500))).toBe('500 F');
  });
});

describe('pastilles', () => {
  it('code promo : pourcentage ou montant', () => {
    expect(lisible(pastilleCodePromo(code()))).toBe('−20 %');
    expect(lisible(pastilleCodePromo(code({ discount_value: 12.5 })))).toBe('−12,5 %');
    expect(lisible(pastilleCodePromo(code({ discount_type: DiscountType.FIXED_AMOUNT, discount_value: 1500 })))).toBe('−1 500 F');
  });

  it('offre de livraison : offerte, réduite, à prix imposé', () => {
    expect(pastilleOffreLivraison(livraison())).toBe('Livraison offerte');
    expect(lisible(pastilleOffreLivraison(livraison({ type: DeliveryOfferType.PERCENTAGE, value: 50 })))).toBe('Livraison −50 %');
    expect(pastilleOffreLivraison(livraison({ type: DeliveryOfferType.PERCENTAGE, value: 100 }))).toBe('Livraison offerte');
    expect(lisible(pastilleOffreLivraison(livraison({ type: DeliveryOfferType.FIXED_AMOUNT, value: 500 })))).toBe('Livraison −500 F');
    expect(lisible(pastilleOffreLivraison(livraison({ type: DeliveryOfferType.FIXED_PRICE, value: 1000 })))).toBe('Livraison à 1 000 F');
  });

  it('prix imposé par paliers : le palier à 0 F est une livraison offerte', () => {
    const offerte = livraison({ type: DeliveryOfferType.FIXED_PRICE, price_tiers: [{ max_km: 8, price: 0 }] });
    expect(pastilleOffreLivraison(offerte)).toBe('Livraison offerte');
    const paliers = livraison({
      type: DeliveryOfferType.FIXED_PRICE,
      price_tiers: [{ max_km: 3, price: 500 }, { max_km: 8, price: 1000 }],
    });
    expect(lisible(pastilleOffreLivraison(paliers))).toBe('Livraison dès 500 F');
  });

  it('prix imposé sans prix : rien à promettre', () => {
    expect(pastilleOffreLivraison(livraison({ type: DeliveryOfferType.FIXED_PRICE, value: 0 }))).toBe('Offre de livraison');
  });
});

describe('conditions', () => {
  it('code promo : le minimum et la fin ; ni plafond de remise ni nombre d’utilisations (réglages de gestion)', () => {
    expect(lisibles(conditionsCodePromo(code()))).toEqual([
      'Minimum de commande : 5 000 F',
      "Jusqu'au dimanche 29 novembre, 23:59",
    ]);
    const toutes = lisibles(conditionsCodePromo(code({ max_discount_amount: 3000, max_usage_per_user: 3 }))).join(' | ');
    expect(toutes).not.toMatch(/plafonn/i);
    expect(toutes).not.toMatch(/fois par client/i);
  });

  it('code promo : sélection de plats, restaurants, sans minimum', () => {
    const lignes = lisibles(
      conditionsCodePromo(
        code({
          min_order_amount: 0,
          max_discount_amount: null,
          max_usage_per_user: 3,
          target_type: TargetType.SPECIFIC_PRODUCTS,
          restaurant_ids: ['restaurant-1'],
        }),
      ),
    );
    expect(lignes).toEqual([
      'Sur une sélection de plats',
      'Dans les restaurants participants',
      "Jusqu'au dimanche 29 novembre, 23:59",
    ]);
  });

  it('offre de livraison : le nombre d’utilisations par client n’est pas affiché', () => {
    const lignes = lisibles(conditionsOffreLivraison(livraison({ max_usage_per_user: 2 }))).join(' | ');
    expect(lignes).not.toMatch(/fois par client/i);
  });

  it('offre de livraison : minimum, distance, jours, heures, fin', () => {
    const lignes = lisibles(
      conditionsOffreLivraison(
        livraison({
          type: DeliveryOfferType.FIXED_PRICE,
          price_tiers: [{ max_km: 8, price: 0 }],
          days_of_week: ['sunday', 'saturday'],
          time_start: '18:00',
          time_end: '20:00',
          dish_ids: ['plat-1'],
        }),
      ),
    );
    expect(lignes).toEqual([
      'Dès 8 000 F de commande',
      "Jusqu'à 8 km",
      'Avec un plat de la sélection dans le panier',
      'Le samedi et le dimanche',
      'De 18:00 à 20:00',
      "Jusqu'au dimanche 29 novembre, 23:59",
    ]);
  });

  it('offre de livraison à plusieurs paliers : chaque distance et son prix', () => {
    const lignes = lisibles(
      conditionsOffreLivraison(
        livraison({
          min_order_amount: 0,
          type: DeliveryOfferType.FIXED_PRICE,
          price_tiers: [{ max_km: 8, price: 1000 }, { max_km: 3, price: 0 }],
        }),
      ),
    );
    expect(lignes[0]).toBe("Jusqu'à 3 km : offerte, jusqu'à 8 km : 1 000 F");
  });

  it('aucune phrase avec un tiret cadratin', () => {
    const toutes = [...conditionsCodePromo(code()), ...conditionsOffreLivraison(livraison({ days_of_week: ['monday'] }))];
    for (const ligne of toutes) expect(ligne).not.toMatch(/[–—]/);
  });
});

describe('jauge du panier', () => {
  it('ce qu’il reste à ajouter, et ce que la livraison coûtera alors', () => {
    expect(lisible(phraseOffreProche(1500, 0))).toBe('Encore 1 500 F pour la livraison offerte');
    expect(lisible(phraseOffreProche(500, 500))).toBe('Encore 500 F pour une livraison à 500 F');
  });
});

describe('creneauLivraison', () => {
  it('sans jour ni heure : toujours en cours, sans interruption', () => {
    expect(creneauLivraison(livraison(), SAMEDI_MIDI)).toEqual({ enCours: true, fin: null });
  });

  it('plage de la journée : en cours dedans, jusqu’à sa dernière minute', () => {
    const eclair = livraison({ time_start: '11:00', time_end: '14:00' });
    expect(creneauLivraison(eclair, SAMEDI_MIDI)).toEqual({ enCours: true, fin: new Date(2026, 10, 28, 14, 0, 59) });
    expect(creneauLivraison(eclair, le(28, 14, 0)).enCours).toBe(true);
    expect(creneauLivraison(eclair, le(28, 14, 1)).enCours).toBe(false);
    expect(creneauLivraison(eclair, le(28, 10, 59)).enCours).toBe(false);
  });

  it('plage qui passe minuit : avant minuit elle finit le lendemain, après minuit le jour même', () => {
    const nuit = livraison({ time_start: '22:00', time_end: '02:00' });
    expect(creneauLivraison(nuit, le(28, 23, 0))).toEqual({ enCours: true, fin: new Date(2026, 10, 29, 2, 0, 59) });
    expect(creneauLivraison(nuit, le(29, 1, 0))).toEqual({ enCours: true, fin: new Date(2026, 10, 29, 2, 0, 59) });
    expect(creneauLivraison(nuit, le(28, 12, 0)).enCours).toBe(false);
  });

  it('certains jours : hors de ces jours, pas en cours', () => {
    const weekEnd = livraison({ days_of_week: ['saturday', 'sunday'] });
    expect(creneauLivraison(weekEnd, le(27, 12, 0)).enCours).toBe(false); // vendredi
    // Samedi : en cours jusqu'à dimanche soir, dernier jour d'affilée.
    expect(creneauLivraison(weekEnd, SAMEDI_MIDI)).toEqual({ enCours: true, fin: new Date(2026, 10, 29, 23, 59, 59) });
  });

  it('jour et heure : il faut les deux', () => {
    const samediSoir = livraison({ days_of_week: ['saturday'], time_start: '18:00', time_end: '20:00' });
    expect(creneauLivraison(samediSoir, le(28, 19, 0)).enCours).toBe(true);
    expect(creneauLivraison(samediSoir, le(29, 19, 0)).enCours).toBe(false);
  });

  it('les sept jours cochés : sans interruption', () => {
    const tous = livraison({ days_of_week: ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'] });
    expect(creneauLivraison(tous, SAMEDI_MIDI)).toEqual({ enCours: true, fin: null });
  });
});

describe('versMiseEnAvant : annonce sans offre', () => {
  it('publiée : montrée, sans offre ni compte à rebours, bouton « Découvrir »', () => {
    const mise = versMiseEnAvant(nouveaute({ link: '/(common)/products/plat-1' }), ctx());
    expect(mise).toEqual(
      expect.objectContaining({
        id: 'nouveaute-1',
        titre: 'WEEK-END NATION',
        phrase: '20 % sur tout votre panier.',
        image: 'chicken-nation/news/banniere.jpg',
        lien: '/(common)/products/plat-1',
        bouton: 'Découvrir',
        emplacements: [NewsPlacement.BANNER],
        debut: null,
        fin: null,
        en_cours: true,
        offre: null,
      }),
    );
  });

  it('non publiée : cachée', () => {
    expect(versMiseEnAvant(nouveaute({ isActive: false }), ctx())).toBeNull();
  });

  it('sa propre période : cachée avant le début et après la fin, datée entre les deux', () => {
    const datee = nouveaute({ startsAt: le(28, 10), endsAt: le(28, 18) });
    expect(versMiseEnAvant(datee, ctx({ maintenant: le(28, 9) }))).toBeNull();
    expect(versMiseEnAvant(datee, ctx({ maintenant: le(28, 19) }))).toBeNull();
    const mise = versMiseEnAvant(datee, ctx());
    expect(mise?.debut).toBe(le(28, 10).toISOString());
    expect(mise?.fin).toBe(le(28, 18).toISOString());
  });

  it('cible propre : seuls les clients visés la voient', () => {
    const etudiants = nouveaute({ audiences: [DishAudience.ETUDIANT] });
    expect(versMiseEnAvant(etudiants, ctx())).toBeNull();
    expect(versMiseEnAvant(etudiants, ctx({ audiences: [DishAudience.STANDARD] }))).toBeNull();
    expect(versMiseEnAvant(etudiants, ctx({ audiences: [DishAudience.ETUDIANT, DishAudience.STANDARD] }))).not.toBeNull();
  });

  it('images : la fenêtre d’annonce prend sa photo, sinon la bannière', () => {
    expect(versMiseEnAvant(nouveaute(), ctx())?.image_fenetre).toBe('chicken-nation/news/banniere.jpg');
    const illustree = nouveaute({ popupImageUrl: 'chicken-nation/news/fenetre.jpg', illustrationUrl: 'chicken-nation/news/chrono.png' });
    expect(versMiseEnAvant(illustree, ctx())).toEqual(
      expect.objectContaining({ image_fenetre: 'chicken-nation/news/fenetre.jpg', illustration: 'chicken-nation/news/chrono.png' }),
    );
  });

  it('texte du bouton choisi au back-office', () => {
    expect(versMiseEnAvant(nouveaute({ buttonLabel: ' Commander ' }), ctx())?.bouton).toBe('Commander');
  });
});

describe('versMiseEnAvant : code promo', () => {
  it('public et en cours : le code, sa pastille, ses conditions, sa fin', () => {
    const mise = versMiseEnAvant(avecCode(), ctx());
    expect(mise?.bouton).toBe("Voir l'offre");
    expect(mise?.fin).toBe(le(29, 23, 59).toISOString());
    expect(mise?.debut).toBe(le(20).toISOString());
    expect(mise?.offre).toEqual(
      expect.objectContaining({
        type: NewsOfferType.PROMO_CODE,
        id: 'code-1',
        code: 'NATION20',
        minimum: 5000,
        tout_le_menu: true,
        plats: [],
        categories: [],
      }),
    );
    expect(lisible(mise!.offre!.pastille)).toBe('−20 %');
    expect(mise!.offre!.conditions.length).toBeGreaterThan(0);
  });

  it.each([
    ['pas marqué public (coupon du CRM, code réservé)', { is_public: false }],
    ['désactivé', { is_active: false }],
    ['supprimé', { entity_status: 'DELETED' }],
    ['pas encore commencé', { start_date: le(29) }],
    ['terminé', { expiration_date: le(27) }],
    ['épuisé pour tout le monde', { max_usage: 100, usage_count: 100 }],
  ])('code %s : la mise en avant s’éteint seule', (_nom, surcharge) => {
    expect(versMiseEnAvant(avecCode(surcharge), ctx())).toBeNull();
  });

  it('code que CE client a déjà utilisé : caché pour lui, montré aux autres', () => {
    expect(versMiseEnAvant(avecCode(), ctx({ codesEpuises: new Set(['code-1']) }))).toBeNull();
    expect(versMiseEnAvant(avecCode(), ctx({ codesEpuises: new Set(['autre-code']) }))).not.toBeNull();
  });

  it('code lié mais absent (supprimé en base) : caché', () => {
    expect(versMiseEnAvant(nouveaute({ offerType: NewsOfferType.PROMO_CODE, promoCode: null }), ctx())).toBeNull();
  });

  it('plats ou catégories visés : listés, sans doublon', () => {
    const plats = versMiseEnAvant(
      avecCode({
        target_type: TargetType.SPECIFIC_PRODUCTS,
        promo_code_targeted_dishes: [{ dish_id: 'plat-1' }, { dish_id: 'plat-2' }, { dish_id: 'plat-1' }],
      }),
      ctx(),
    );
    expect(plats?.offre).toEqual(expect.objectContaining({ tout_le_menu: false, plats: ['plat-1', 'plat-2'], categories: [] }));
    const categories = versMiseEnAvant(
      avecCode({ target_type: TargetType.CATEGORIES, promo_code_targeted_categories: [{ category_id: 'categorie-1' }] }),
      ctx(),
    );
    expect(categories?.offre).toEqual(expect.objectContaining({ tout_le_menu: false, plats: [], categories: ['categorie-1'] }));
  });

  it('la fin la plus proche vaut : celle de l’annonce ou celle du code', () => {
    const mise = versMiseEnAvant(avecCode({}, { endsAt: le(28, 20) }), ctx());
    expect(mise?.fin).toBe(le(28, 20).toISOString());
  });
});

describe('versMiseEnAvant : offre de livraison', () => {
  it('en cours : son nom, sa pastille, son minimum, sa fin', () => {
    const mise = versMiseEnAvant(avecLivraison(), ctx());
    expect(mise?.offre).toEqual(
      expect.objectContaining({
        type: NewsOfferType.DELIVERY_OFFER,
        id: 'offre-1',
        nom: 'Livraison week-end',
        pastille: 'Livraison offerte',
        code: null,
        minimum: 8000,
        tout_le_menu: true,
      }),
    );
    expect(mise?.en_cours).toBe(true);
    expect(mise?.fin).toBe(le(29, 23, 59).toISOString());
  });

  it.each([
    ['désactivée', { is_active: false }],
    ['supprimée', { entity_status: 'DELETED' }],
    ['terminée', { expiration_date: le(27) }],
    ['réservée au centre d’appels', { channel: 'CALL_CENTER' }],
    ['épuisée', { max_usage: 10, usage_count: 10 }],
  ])('offre %s : cachée', (_nom, surcharge) => {
    expect(versMiseEnAvant(avecLivraison(surcharge), ctx())).toBeNull();
  });

  it('offre « App uniquement » : montrée dans l’appli et sur le site', () => {
    expect(versMiseEnAvant(avecLivraison({ channel: 'APP' }), ctx())).not.toBeNull();
  });

  it('offre réservée aux étudiants : annoncée aux étudiants seulement', () => {
    const etudiante = avecLivraison({ target_etudiant: true });
    expect(versMiseEnAvant(etudiante, ctx())).toBeNull();
    expect(versMiseEnAvant(etudiante, ctx({ audiences: [DishAudience.VIP] }))).toBeNull();
    expect(versMiseEnAvant(etudiante, ctx({ audiences: [DishAudience.ETUDIANT] }))).not.toBeNull();
  });

  it('créneau éclair : dedans, le compte à rebours va à la fin du créneau', () => {
    const eclair = avecLivraison({ time_start: '11:00', time_end: '14:00' });
    const mise = versMiseEnAvant(eclair, ctx());
    expect(mise?.en_cours).toBe(true);
    expect(mise?.fin).toBe(new Date(2026, 10, 28, 14, 0, 59).toISOString());
  });

  it('hors du créneau : toujours annoncée, mais pas en cours', () => {
    const eclair = avecLivraison({ time_start: '18:00', time_end: '20:00' });
    const mise = versMiseEnAvant(eclair, ctx());
    expect(mise).not.toBeNull();
    expect(mise?.en_cours).toBe(false);
    expect(mise?.fin).toBe(le(29, 23, 59).toISOString());
  });

  it('plats et catégories de l’offre : listés pour les pastilles', () => {
    const mise = versMiseEnAvant(avecLivraison({ dish_ids: ['plat-1'], category_ids: ['categorie-1'] }), ctx());
    expect(mise?.offre).toEqual(expect.objectContaining({ tout_le_menu: false, plats: ['plat-1'], categories: ['categorie-1'] }));
  });
});

describe('versMiseEnAvant : plats en promotion et jeu', () => {
  it('plats en promotion : montrée seulement s’il y en a', () => {
    const promos = nouveaute({ offerType: NewsOfferType.DISH_PROMOTIONS });
    expect(versMiseEnAvant(promos, ctx())).toBeNull();
    const mise = versMiseEnAvant(promos, ctx({ platsEnPromotion: true }));
    expect(mise?.offre).toEqual(expect.objectContaining({ type: NewsOfferType.DISH_PROMOTIONS, pastille: 'Promo', code: null }));
  });

  it('jeu : montré tant qu’un jeu est ouvert, jusqu’à sa fin', () => {
    const jeu = nouveaute({ offerType: NewsOfferType.GAME });
    expect(versMiseEnAvant(jeu, ctx())).toBeNull();
    const ouvert = { id: 'jeu-1', title: 'Combo mystère', ends_at: le(29, 20) };
    const mise = versMiseEnAvant(jeu, ctx({ jeu: ouvert }));
    expect(mise?.fin).toBe(le(29, 20).toISOString());
    expect(mise?.offre).toEqual(expect.objectContaining({ type: NewsOfferType.GAME, id: 'jeu-1', nom: 'Combo mystère' }));
    expect(versMiseEnAvant(jeu, ctx({ jeu: { ...ouvert, ends_at: le(27) } }))).toBeNull();
  });
});

describe('composerVitrine', () => {
  it('celle qui finit le plus tôt d’abord, les annonces sans date ensuite, les plus récentes devant', () => {
    const liste = composerVitrine(
      [
        nouveaute({ id: 'ancienne-annonce', createdAt: le(1) }),
        avecCode({}, { id: 'code-dimanche' }),
        nouveaute({ id: 'annonce-recente', createdAt: le(27) }),
        avecLivraison({ time_start: '11:00', time_end: '14:00' }, { id: 'eclair' }),
        nouveaute({ id: 'cachee', isActive: false }),
      ],
      ctx(),
    );
    expect(liste.map((m) => m.id)).toEqual(['eclair', 'code-dimanche', 'annonce-recente', 'ancienne-annonce']);
  });
});

describe('saisie au back-office', () => {
  it('emplacements : liste, texte ou JSON ; inconnus et doublons écartés', () => {
    expect(lireEmplacements('BANNER,OPENING_POPUP')).toEqual([NewsPlacement.BANNER, NewsPlacement.OPENING_POPUP]);
    expect(lireEmplacements('["DISH_BADGE","DISH_BADGE","AILLEURS"]')).toEqual([NewsPlacement.DISH_BADGE]);
    expect(lireEmplacements(['OFFERS_BLOCK', 42])).toEqual([NewsPlacement.OFFERS_BLOCK]);
    expect(lireEmplacements('')).toEqual([]);
    expect(lireEmplacements(undefined)).toBeUndefined();
  });

  it('couleur : « #RRGGBB » seulement', () => {
    expect(lireCouleur('#f17922')).toBe('#F17922');
    expect(lireCouleur('orange')).toBeNull();
    expect(lireCouleur('#FFF')).toBeNull();
    expect(lireCouleur(null)).toBeNull();
  });

  it('une nouveauté ne garde que le lien de son type d’offre', () => {
    const ids = { promoCodeId: 'code-1', deliveryOfferId: 'offre-1' };
    expect(liensDeLOffre(NewsOfferType.PROMO_CODE, ids)).toEqual({ promoCodeId: 'code-1', deliveryOfferId: null });
    expect(liensDeLOffre(NewsOfferType.DELIVERY_OFFER, ids)).toEqual({ promoCodeId: null, deliveryOfferId: 'offre-1' });
    expect(liensDeLOffre(NewsOfferType.NONE, ids)).toEqual({ promoCodeId: null, deliveryOfferId: null });
    expect(liensDeLOffre(NewsOfferType.DISH_PROMOTIONS, ids)).toEqual({ promoCodeId: null, deliveryOfferId: null });
  });
});
