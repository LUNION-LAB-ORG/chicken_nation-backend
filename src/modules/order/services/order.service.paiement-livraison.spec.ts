/**
 * COMMANDE À PAYER À LA RÉCEPTION, création par `createv2` (site le 19/10,
 * application et site sous le même réglage le 26/11).
 *
 * Sur le site (canal WEB) comme dans l'application (canal APP) : un moyen de
 * paiement connu (site), un type proposé, un moyen permis pour ce type, puis
 * le parcours réglé au back-office. « Après confirmation » : la commande est
 * un BROUILLON à confirmer, ni « Nouvelle commande » au restaurant, ni socket
 * vers sa salle, une seule à la fois par client. « Directe » : elle part au
 * restaurant, acceptée dès la création. Sa taxe est comptée comme pour un
 * paiement en ligne (on affiche exactement ce que le serveur facture).
 *
 * Méthode testée en isolation, comme order.service.audience.spec.ts : seules
 * les dépendances qu'elle lit sont greffées. La recherche d'une commande à
 * confirmer ÉVALUE le `where` reçu contre les commandes en base.
 *
 * En fin de fichier : l'annulation par le centre d'appels depuis « À
 * relancer » (`updateStatus` avec `conditionEcriture`), écriture évaluée de
 * même contre la ligne en base ; puis le paiement en ligne bloqué (30/11) :
 * la commande est enregistrée pour le centre d'appels, le client lit que le
 * service de paiement est indisponible.
 */
import { BadRequestException, ConflictException } from '@nestjs/common';
import {
  EntityStatus,
  LoyaltyLevel,
  OrderChannel,
  OrderStatus,
  OrderType,
  PaymentMethod,
  Prisma,
  UserRole,
} from '@prisma/client';
import { estBrouillon } from '../helpers/brouillons.rules';
import { OrderV2Helper } from '../helpers/orderv2.helper';
import type { ModeReception, ReglagesCommande } from '../helpers/reglages-commande.rules';
import { A_CONFIRMER_WHERE } from '../helpers/paiement-livraison.rules';
import { correspond } from '../relance/relance.base-simulee-spec';
import { OrderService } from './order.service';

const CLIENT = '44444444-4444-4444-8444-444444444444';
const AUTRE_CLIENT = '55555555-5555-4555-8555-555555555555';
const RESTAURANT_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const client = {
  customer_id: CLIENT,
  loyalty_level: LoyaltyLevel.STANDARD,
  profile_type: null,
  total_points: 0,
  fullname: 'Awa Koné',
  phone: '+2250700000000',
  email: null,
  expo_token: 'ExponentPushToken[client]',
};

type Ligne = Record<string, unknown>;

/** Commande déjà en base (pour le contrôle « une seule à la fois »). */
const enBase = (surcharge: Ligne = {}): Ligne => ({
  reference: 'ORD-261019-11111',
  customer_id: CLIENT,
  created_at: new Date('2026-10-19T09:00:00.000Z'),
  auto: true,
  channel: OrderChannel.WEB,
  a_confirmer: false,
  payment_method: PaymentMethod.OFFLINE,
  paied: false,
  status: OrderStatus.PENDING,
  entity_status: EntityStatus.ACTIVE,
  ...surcharge,
});

/** Tout proposé, en ligne ou à la réception : ces tests règlent ce qu'ils regardent. */
const TOUT_PERMIS: ReglagesCommande = {
  DELIVERY: { actif: true, paiement: 'LES_DEUX', message: null },
  PICKUP: { actif: true, paiement: 'LES_DEUX', message: null },
  TABLE: { actif: true, paiement: 'LES_DEUX', message: null },
};

function monter({
  types = {} as Partial<ReglagesCommande>,
  reception = 'APRES_CONFIRMATION' as ModeReception,
  commandes = [] as Ligne[],
  /** Verdict du paiement en ligne selon le restaurant (null : pas encore connu). Absent : service non greffé. */
  paiement = undefined as ((restaurantId: string | null) => Ligne) | undefined,
} = {}) {
  const tx = {
    order: { create: jest.fn(async ({ data }: { data: Ligne }) => ({ id: 'commande-1', ...data })) },
    reward: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
  };
  const greffes = {
    // Panier créé : le centre d'appels est prévenu tout de suite (03/12).
    orderRelance: { surCreation: jest.fn().mockResolvedValue(undefined) },
    prisma: {
      $transaction: jest.fn(async (fn: (t: unknown) => unknown) => fn(tx)),
      reward: { findMany: jest.fn().mockResolvedValue([]) },
      order: {
        findFirst: jest.fn(async ({ where }: { where: Ligne }) => {
          const trouvee = commandes.find((c) => correspond(c, where));
          return trouvee ? { reference: trouvee.reference } : null;
        }),
        findMany: jest.fn(async ({ where }: { where: Ligne }) => commandes.filter((c) => correspond(c, where))),
      },
    },
    ...(paiement && {
      paiementEnLigne: {
        disponibilite: jest.fn(async ({ restaurantId }: { restaurantId: string | null }) => paiement(restaurantId)),
      },
    }),
    orderHelperV2: {
      resolveCustomerData: jest.fn().mockResolvedValue(client),
      getDishesWithDetails: jest.fn().mockResolvedValue([{ id: 'plat-1', name: 'Poulet braisé', audiences: [] }]),
      calculateOrderDetails: jest.fn().mockResolvedValue({
        orderItems: [],
        netAmount: 10000,
        totalDishes: 10000,
        totalDishesEtOptions: 10000,
      }),
      applyPromoCode: jest.fn().mockResolvedValue({ discount: 0, type: null }),
      validateAddress: jest.fn().mockResolvedValue({ latitude: 5.35, longitude: -3.98 }),
      findEligibleDeliveryRestaurant: jest.fn().mockResolvedValue({ id: RESTAURANT_A }),
      validateRestaurantChoice: jest.fn().mockResolvedValue({ id: RESTAURANT_A }),
      calculateTax: jest.fn().mockResolvedValue(500),
      generateOrderReference: jest.fn().mockReturnValue('ORD-261019-22222'),
      getOrderStatus: jest.fn().mockReturnValue(OrderStatus.PENDING),
      // Types, paiement et parcours (26/11), application et site.
      reglagesCommande: jest.fn().mockResolvedValue({ types: { ...TOUT_PERMIS, ...types }, reception }),
    },
    deliveryFeeHelper: {
      isAppDeliveryDisabled: jest.fn().mockResolvedValue({ disabled: false, message: '' }),
      calculeFraisLivraison: jest.fn().mockResolvedValue({
        montant: 1000,
        original_montant: 1000,
        discount: 0,
        service: 'TURBO',
        zone_id: null,
        distance: 3,
      }),
    },
    orderHelper: { remiseFidelite: jest.fn().mockResolvedValue({ remise: 0, points: 0 }) },
    generateDataService: { generateRecoveryCode: jest.fn().mockReturnValue('1234') },
    orderEvent: { orderCreatedEvent: jest.fn() },
    orderWebSocketService: { emitOrderCreated: jest.fn() },
    signalerAnomalieLivraison: jest.fn().mockResolvedValue(undefined),
    logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
  };
  const service = Object.create(OrderService.prototype) as OrderService;
  Object.assign(service, greffes);
  return { service, tx, ...greffes };
}

const corps = (surcharge: Ligne = {}) =>
  ({
    items: [{ dish_id: 'plat-1', quantity: 1, epice: false, supplements: [] }],
    type: OrderType.DELIVERY,
    address: JSON.stringify({ title: 'Maison', latitude: 5.35, longitude: -3.98 }),
    payment_method: PaymentMethod.OFFLINE,
    ...surcharge,
  }) as never;

/** Le texte d'un refus, espaces insécables lues comme des espaces. */
async function refus(promesse: Promise<unknown>) {
  try {
    await promesse;
  } catch (e) {
    return { classe: (e as Error).constructor, message: (e as Error).message.replace(/\u00a0/g, ' ') };
  }
  throw new Error('La promesse devait être rejetée');
}

const EN_LIGNE_SEULEMENT = { actif: true, paiement: 'EN_LIGNE' as const, message: null };
const aEmporter = (payment_method: PaymentMethod, surcharge: Ligne = {}) =>
  corps({ type: OrderType.PICKUP, restaurant_id: RESTAURANT_A, address: undefined, payment_method, ...surcharge });

describe('OrderService.createv2 : à payer à la réception, APRÈS CONFIRMATION (réglage par défaut)', () => {
  it('site : commande à confirmer créée, brouillon, taxe comptée, restaurant tenu à l’écart', async () => {
    const m = monter();

    const commande = await m.service.createv2(CLIENT, corps(), OrderChannel.WEB);

    const donnees = m.tx.order.create.mock.calls[0][0].data;
    expect(donnees).toEqual(
      expect.objectContaining({
        channel: OrderChannel.WEB,
        payment_method: PaymentMethod.OFFLINE,
        auto: true,
        paied: false,
        status: OrderStatus.PENDING,
        // Le repère est posé : la commande attend l'appel du centre d'appels.
        a_confirmer: true,
        tax: 500,
        delivery_fee: 1000,
        // Exactement ce que le site a affiché : articles, frais de service, livraison.
        amount: 11500,
      }),
    );
    expect(donnees.accepted_at).toBeUndefined();
    expect(estBrouillon(commande)).toBe(true);
    // Ni « Nouvelle commande » au restaurant, ni « Commande confirmée ! » au client.
    expect(m.orderEvent.orderCreatedEvent).toHaveBeenCalledWith(expect.objectContaining({ brouillon: true }));
    // Socket : charge réduite au back office, rien vers la salle du restaurant.
    expect(m.orderWebSocketService.emitOrderCreated).toHaveBeenCalledWith(commande, { brouillon: true });
    // À relancer dès la création (03/12) : le centre d'appels est prévenu tout de suite.
    expect(m.orderRelance.surCreation).toHaveBeenCalledWith(commande.id);
    // Contrôle « une seule à la fois » sur ce client et cette règle.
    expect(m.prisma.order.findFirst.mock.calls[0][0].where).toEqual({ customer_id: CLIENT, ...A_CONFIRMER_WHERE });
  });

  it('application : même parcours, la commande porte le repère et attend le centre d’appels', async () => {
    const m = monter();

    const commande = await m.service.createv2(CLIENT, corps(), OrderChannel.APP);

    expect(m.tx.order.create.mock.calls[0][0].data).toEqual(
      expect.objectContaining({
        channel: OrderChannel.APP,
        payment_method: PaymentMethod.OFFLINE,
        status: OrderStatus.PENDING,
        a_confirmer: true,
        auto: true,
        paied: false,
      }),
    );
    // Un brouillon, comme celle du site : le restaurant ne la voit pas encore.
    expect(estBrouillon(commande)).toBe(true);
    expect(m.orderEvent.orderCreatedEvent).toHaveBeenCalledWith(expect.objectContaining({ brouillon: true }));
    expect(m.orderWebSocketService.emitOrderCreated).toHaveBeenCalledWith(commande, { brouillon: true });
    // À relancer dès la création (03/12) : le centre d'appels est prévenu tout de suite.
    expect(m.orderRelance.surCreation).toHaveBeenCalledWith(commande.id);
  });

  it('à emporter ou sur place à payer au restaurant, quand le réglage le permet : à confirmer aussi', async () => {
    for (const type of [OrderType.PICKUP, OrderType.TABLE]) {
      for (const canal of [OrderChannel.WEB, OrderChannel.APP]) {
        const m = monter();
        const commande = await m.service.createv2(
          CLIENT,
          corps({ type, restaurant_id: RESTAURANT_A, address: undefined }),
          canal,
        );
        expect({ type, canal, donnees: m.tx.order.create.mock.calls[0][0].data }).toEqual({
          type,
          canal,
          donnees: expect.objectContaining({ status: OrderStatus.PENDING, a_confirmer: true, channel: canal }),
        });
        expect(estBrouillon(commande)).toBe(true);
      }
    }
  });

  it('une commande à confirmer du même client attend déjà : 409 qui la nomme, rien créé', async () => {
    const m = monter({ commandes: [enBase()] });

    const erreur = await refus(m.service.createv2(CLIENT, corps(), OrderChannel.WEB));

    expect(erreur).toEqual({
      classe: ConflictException,
      message:
        'Vous avez déjà une commande en attente de confirmation (ORD-261019-11111) : notre équipe vous appelle. ' +
        'Pour la changer, ouvrez-la puis « Modifier ma commande ».',
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('application : même limite, sans renvoyer à « Modifier ma commande » ; une commande de l’appli avec le repère bloque aussi', async () => {
    const enAttenteAppli = enBase({ channel: OrderChannel.APP, a_confirmer: true, reference: 'ORD-261126-33333' });
    const m = monter({ commandes: [enAttenteAppli] });

    const erreur = await refus(m.service.createv2(CLIENT, corps(), OrderChannel.APP));

    expect(erreur).toEqual({
      classe: ConflictException,
      message: 'Vous avez déjà une commande en attente de confirmation (ORD-261126-33333) : notre équipe vous appelle.',
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
    // La limite vaut d'un canal à l'autre : le site refuse aussi.
    const site = monter({ commandes: [enAttenteAppli] });
    expect((await refus(site.service.createv2(CLIENT, corps(), OrderChannel.WEB))).classe).toBe(ConflictException);
  });

  it('ne bloquent pas : la commande d’un autre client, une commande confirmée, annulée par le client, en ligne, ou une ancienne commande en espèces de l’application (sans repère)', async () => {
    const m = monter({
      commandes: [
        enBase({ customer_id: AUTRE_CLIENT }),
        enBase({ auto: false, status: OrderStatus.ACCEPTED }),
        enBase({ status: OrderStatus.CANCELLED, entity_status: EntityStatus.DELETED, cancelled_by: 'client' }),
        enBase({ payment_method: PaymentMethod.ONLINE }),
        enBase({ channel: OrderChannel.APP }),
        enBase({ channel: null }),
      ],
    });

    await m.service.createv2(CLIENT, corps(), OrderChannel.WEB);

    expect(m.tx.order.create).toHaveBeenCalledTimes(1);
  });
});

describe('OrderService.createv2 : à payer à la réception, DIRECTE', () => {
  it('application : la commande va directement au restaurant, acceptée dès la création', async () => {
    const m = monter({ reception: 'DIRECTE', commandes: [enBase()] });

    const commande = await m.service.createv2(CLIENT, aEmporter(PaymentMethod.OFFLINE));

    expect(commande).toEqual(
      expect.objectContaining({
        channel: OrderChannel.APP,
        payment_method: PaymentMethod.OFFLINE,
        status: OrderStatus.ACCEPTED,
        a_confirmer: false,
        paied: false,
      }),
    );
    expect((commande as { accepted_at?: Date | null }).accepted_at).toBeInstanceOf(Date);
    // Pas une commande à confirmer : le restaurant la reçoit, sans appel du centre d'appels,
    // et la limite « une seule à la fois » ne joue pas.
    expect(m.prisma.order.findFirst).not.toHaveBeenCalled();
    expect(estBrouillon(commande)).toBe(false);
    expect(m.orderEvent.orderCreatedEvent).toHaveBeenCalledWith(expect.objectContaining({ brouillon: false }));
    expect(m.orderWebSocketService.emitOrderCreated).toHaveBeenCalledWith(commande, { brouillon: false });
    // Commande effective : rien à relancer.
    expect(m.orderRelance.surCreation).not.toHaveBeenCalled();
  });

  it('site : même parcours, la commande n’attend plus le centre d’appels', async () => {
    const m = monter({ reception: 'DIRECTE', commandes: [enBase()] });

    const commande = await m.service.createv2(CLIENT, corps(), OrderChannel.WEB);

    expect(commande).toEqual(
      expect.objectContaining({
        channel: OrderChannel.WEB,
        payment_method: PaymentMethod.OFFLINE,
        status: OrderStatus.ACCEPTED,
        a_confirmer: false,
      }),
    );
    expect((commande as { accepted_at?: Date | null }).accepted_at).toBeInstanceOf(Date);
    expect(estBrouillon(commande)).toBe(false);
    expect(m.prisma.order.findFirst).not.toHaveBeenCalled();
    expect(m.orderEvent.orderCreatedEvent).toHaveBeenCalledWith(expect.objectContaining({ brouillon: false }));
  });
});

describe('OrderService.createv2 : types et paiement réglés au back-office, application et site', () => {
  it('site sans moyen de paiement, ou un moyen inconnu : 400, avant toute lecture des réglages', async () => {
    for (const payment_method of [undefined, null, 'ESPECES']) {
      const m = monter();
      const erreur = await refus(m.service.createv2(CLIENT, corps({ payment_method }), OrderChannel.WEB));
      expect({ payment_method, erreur }).toEqual({
        payment_method,
        erreur: { classe: BadRequestException, message: 'Choisissez un moyen de paiement.' },
      });
      expect(m.orderHelperV2.reglagesCommande).not.toHaveBeenCalled();
    }
  });

  it('livraison à payer en ligne seulement : le site garde son message, rien créé', async () => {
    const m = monter({ types: { DELIVERY: EN_LIGNE_SEULEMENT } });

    const erreur = await refus(m.service.createv2(CLIENT, corps(), OrderChannel.WEB));

    expect(erreur).toEqual({
      classe: BadRequestException,
      message: 'Le paiement à la livraison est indisponible pour le moment : payez en ligne.',
    });
    expect(m.prisma.$transaction).not.toHaveBeenCalled();
  });

  it('en ligne seulement : à la réception refusé, pour le site comme pour l’application', async () => {
    for (const canal of [OrderChannel.WEB, OrderChannel.APP]) {
      const m = monter({ types: { PICKUP: EN_LIGNE_SEULEMENT } });
      const rejet = await refus(m.service.createv2(CLIENT, aEmporter(PaymentMethod.OFFLINE), canal));
      expect({ canal, rejet }).toEqual({
        canal,
        rejet: { classe: BadRequestException, message: 'Pour ce mode de réception, le paiement se fait en ligne.' },
      });
      expect(m.tx.order.create).not.toHaveBeenCalled();
    }
  });

  it('à la réception seulement : en ligne refusé', async () => {
    const reglage = { PICKUP: { actif: true, paiement: 'A_LA_RECEPTION' as const, message: null } };
    const appli = monter({ types: reglage });
    const rejet = await refus(appli.service.createv2(CLIENT, aEmporter(PaymentMethod.ONLINE)));
    expect(rejet.classe).toBe(BadRequestException);
    expect(rejet.message).toContain('le paiement se fait au restaurant');
    expect(rejet.message).toContain("Mettez l'application à jour");
    expect(appli.tx.order.create).not.toHaveBeenCalled();

    const site = monter({ types: reglage });
    const rejetSite = await refus(site.service.createv2(CLIENT, aEmporter(PaymentMethod.ONLINE), OrderChannel.WEB));
    expect(rejetSite.message).toBe('Pour ce mode de réception, le paiement se fait au restaurant.');
  });

  it('les réglages sont lus pour le canal de la commande', async () => {
    for (const [canal, attendu] of [
      [OrderChannel.WEB, 'WEB'],
      [OrderChannel.APP, 'APP'],
    ] as const) {
      const m = monter({});
      await m.service.createv2(CLIENT, aEmporter(PaymentMethod.ONLINE), canal).catch(() => undefined);
      const lecture = (m.service as unknown as { orderHelperV2: { reglagesCommande: jest.Mock } }).orderHelperV2
        .reglagesCommande;
      expect(lecture.mock.calls[0][1]).toBe(attendu);
    }
  });

  it('type non proposé : refus avec son message, pour le site comme pour l’application', async () => {
    for (const canal of [OrderChannel.WEB, OrderChannel.APP]) {
      const m = monter({
        types: { PICKUP: { actif: false, paiement: 'EN_LIGNE', message: 'La commande à emporter n’est pas proposée.' } },
      });
      const rejet = await refus(m.service.createv2(CLIENT, aEmporter(PaymentMethod.ONLINE), canal));
      expect({ canal, rejet }).toEqual({
        canal,
        rejet: { classe: BadRequestException, message: 'La commande à emporter n’est pas proposée.' },
      });
    }
  });

  it('le type se contrôle avant le doublon : un type non proposé ne lit pas les commandes en attente', async () => {
    const m = monter({
      types: { DELIVERY: { actif: false, paiement: 'LES_DEUX', message: 'La livraison n’est pas proposée.' } },
      commandes: [enBase()],
    });
    expect((await refus(m.service.createv2(CLIENT, corps(), OrderChannel.WEB))).message).toBe(
      'La livraison n’est pas proposée.',
    );
    expect(m.prisma.order.findFirst).not.toHaveBeenCalled();
  });

  it('paiement en ligne : la commande attend son paiement comme avant, sans limite ni repère', async () => {
    for (const canal of [OrderChannel.WEB, OrderChannel.APP]) {
      const m = monter({ commandes: [enBase()] });

      const commande = await m.service.createv2(CLIENT, corps({ payment_method: PaymentMethod.ONLINE }), canal);

      expect(m.prisma.order.findFirst).not.toHaveBeenCalled();
      expect(commande).toEqual(
        expect.objectContaining({ status: OrderStatus.PENDING, payment_method: PaymentMethod.ONLINE, a_confirmer: false }),
      );
      expect(estBrouillon(commande)).toBe(true);
      expect(m.orderEvent.orderCreatedEvent).toHaveBeenCalledWith(expect.objectContaining({ brouillon: true }));
    }
  });
});

describe('OrderV2Helper.reglagesCommande : lecture des réglages, par canal', () => {
  const lire = async (valeurs: Record<string, string | null>, canal: 'APP' | 'WEB') => {
    const helper = Object.create(OrderV2Helper.prototype) as OrderV2Helper;
    const settingsService = { getMany: jest.fn().mockResolvedValue(valeurs) };
    Object.assign(helper, { settingsService });
    const lu = await helper.reglagesCommande(null, canal);
    expect(settingsService.getMany.mock.calls[0][0]).toEqual(
      expect.arrayContaining([
        'order_paiement_reception_appli',
        'order_paiement_reception_site',
        'order_paiement_livraison_appli',
        'order_paiement_livraison_site',
      ]),
    );
    return lu;
  };

  it('rien de réglé : le site confirme d’abord et propose le paiement à la livraison ; l’application part en direct et paie en ligne', async () => {
    const site = await lire({}, 'WEB');
    expect(site.reception).toBe('APRES_CONFIRMATION');
    expect(site.types.DELIVERY).toEqual({ actif: true, paiement: 'LES_DEUX', message: null });
    expect(site.types.PICKUP.paiement).toBe('EN_LIGNE');
    const appli = await lire({}, 'APP');
    expect(appli.reception).toBe('DIRECTE');
    expect(appli.types.DELIVERY).toEqual({ actif: true, paiement: 'EN_LIGNE', message: null });
  });

  it('ancien réglage du site coupé (« 0 ») : la livraison du site se paie en ligne seulement', async () => {
    const site = await lire({ order_paiement_livraison_site: '0' }, 'WEB');
    expect(site.types.DELIVERY.paiement).toBe('EN_LIGNE');
  });

  // « on doit avoir le paramétrage pour le site et le paramétrage pour l'appli,
  // pareil pour commande à payer à la réception » (26/11).
  it('chaque canal lit SON paramétrage : types, paiement et parcours', async () => {
    const valeurs = {
      order_type_emporter_site: '0',
      order_paiement_emporter_appli: 'LES_DEUX',
      order_paiement_reception_appli: 'APRES_CONFIRMATION',
      order_paiement_reception_site: 'DIRECTE',
    };
    const appli = await lire(valeurs, 'APP');
    const site = await lire(valeurs, 'WEB');
    expect([appli.types.PICKUP.actif, site.types.PICKUP.actif]).toEqual([true, false]);
    expect([appli.types.PICKUP.paiement, site.types.PICKUP.paiement]).toEqual(['LES_DEUX', 'EN_LIGNE']);
    expect([appli.reception, site.reception]).toEqual(['APRES_CONFIRMATION', 'DIRECTE']);
  });
});

// ===========================================================================
// Annulation depuis « À relancer » : écriture conditionnée (19/10)
// ===========================================================================

describe('OrderService.updateStatus : annulation conditionnée à « à confirmer » (conditionEcriture)', () => {
  const ID = '11111111-1111-4111-8111-111111111111';
  const AGENT = { userId: 'agent-awa', role: UserRole.CALL_CENTER, reason: 'Client injoignable' };

  /** Commande du site à payer à la livraison, telle que `createv2` l'écrit. */
  const aConfirmer: Ligne = {
    id: ID,
    reference: 'ORD-261019-11111',
    type: OrderType.DELIVERY,
    customer_id: CLIENT,
    restaurant_id: RESTAURANT_A,
    auto: true,
    channel: OrderChannel.WEB,
    payment_method: PaymentMethod.OFFLINE,
    paied: false,
    status: OrderStatus.PENDING,
    entity_status: EntityStatus.ACTIVE,
    cancelled_by: null,
    cancelled_reason: null,
    paiements: [],
  };

  /** `entreTemps` : ce qui change en base entre la lecture du début et l'écriture. */
  function monterStatut(commande: Ligne, entreTemps?: (enBase: Ligne) => Ligne) {
    let enBase: Ligne = { ...commande };
    const prisma = {
      order: {
        updateMany: jest.fn(),
        update: jest.fn(async ({ where, data }: { where: Ligne; data: Ligne }) => {
          if (entreTemps) {
            enBase = entreTemps(enBase);
            entreTemps = undefined;
          }
          if (!correspond(enBase, where)) {
            throw new Prisma.PrismaClientKnownRequestError('Record to update not found.', {
              code: 'P2025',
              clientVersion: 'test',
            });
          }
          enBase = { ...enBase, ...data };
          return { ...enBase };
        }),
      },
      notificationSetting: { findUnique: jest.fn().mockResolvedValue(null) },
    };
    const greffes = {
      // Panier créé : le centre d'appels est prévenu tout de suite (03/12).
      orderRelance: { surCreation: jest.fn().mockResolvedValue(undefined) },
      prisma,
      findById: jest.fn().mockResolvedValue(commande),
      orderHelper: {
        validateStatusTransition: jest.fn(),
        assertPreparationAutorisee: jest.fn(),
        handleStatusSpecificActions: jest.fn().mockResolvedValue(undefined),
        calculateEstimatedTime: jest.fn().mockReturnValue(null),
      },
      promoCodeService: { activateUsageForOrder: jest.fn().mockResolvedValue(undefined) },
      orderCoupon: { restituerPourCommande: jest.fn().mockResolvedValue({ bons: [], codesPromo: [] }) },
      orderEvent: { orderStatusUpdatedEvent: jest.fn() },
      orderWebSocketService: { emitStatusUpdate: jest.fn() },
      logger: { log: jest.fn(), warn: jest.fn(), error: jest.fn() },
    };
    const service = Object.create(OrderService.prototype) as OrderService;
    Object.assign(service, greffes);
    return { service, ...greffes, base: () => enBase };
  }

  it('encore à confirmer : annulée par l’agent, reste active, coupon rendu, aucun son au restaurant', async () => {
    const m = monterStatut(aConfirmer);

    await m.service.updateStatus(ID, OrderStatus.CANCELLED, AGENT, { conditionEcriture: A_CONFIRMER_WHERE });

    expect(m.prisma.order.updateMany).not.toHaveBeenCalled();
    expect(m.prisma.order.update.mock.calls[0][0].where).toEqual({ id: ID, AND: [A_CONFIRMER_WHERE] });
    expect(m.base()).toEqual(
      expect.objectContaining({
        status: OrderStatus.CANCELLED,
        entity_status: EntityStatus.ACTIVE,
        cancelled_by: 'agent-awa',
        cancelled_reason: 'Client injoignable',
      }),
    );
    expect(m.orderCoupon.restituerPourCommande).toHaveBeenCalledWith(expect.objectContaining({ id: ID }), {
      motif: 'ANNULATION',
      acteurId: 'agent-awa',
      acteurRole: UserRole.CALL_CENTER,
    });
    // Le restaurant ne l'a jamais vue : pas de cloche (`etait_brouillon`).
    expect(m.orderEvent.orderStatusUpdatedEvent).toHaveBeenCalledWith(expect.objectContaining({ etait_brouillon: true }));
  });

  it.each([
    ['un collègue la reprend au téléphone', (c: Ligne) => ({ ...c, auto: false, status: OrderStatus.ACCEPTED })],
    [
      'le client l’annule (« Modifier ma commande »)',
      (c: Ligne) => ({ ...c, status: OrderStatus.CANCELLED, entity_status: EntityStatus.DELETED, cancelled_by: 'client' }),
    ],
  ])('%s entre la lecture et l’écriture : 409 « vient de changer », rien écrit ni rendu', async (_cas, changement) => {
    const m = monterStatut(aConfirmer, changement);
    const avant = changement({ ...aConfirmer });

    expect(
      await refus(m.service.updateStatus(ID, OrderStatus.CANCELLED, AGENT, { conditionEcriture: A_CONFIRMER_WHERE })),
    ).toEqual({ classe: ConflictException, message: 'Cette commande vient de changer : actualisez la liste.' });
    expect(m.base()).toEqual(avant);
    expect(m.orderCoupon.restituerPourCommande).not.toHaveBeenCalled();
    expect(m.orderEvent.orderStatusUpdatedEvent).not.toHaveBeenCalled();
    expect(m.orderWebSocketService.emitStatusUpdate).not.toHaveBeenCalled();
  });

  it('sans l’option : écriture et erreurs inchangées', async () => {
    const m = monterStatut(aConfirmer);
    await m.service.updateStatus(ID, OrderStatus.CANCELLED, AGENT);
    expect(m.prisma.order.update.mock.calls[0][0].where).toEqual({ id: ID });

    // Une écriture introuvable remonte telle quelle, comme avant.
    const n = monterStatut(aConfirmer);
    const introuvable = new Prisma.PrismaClientKnownRequestError('Record to update not found.', {
      code: 'P2025',
      clientVersion: 'test',
    });
    n.prisma.order.update.mockRejectedValueOnce(introuvable);
    await expect(n.service.updateStatus(ID, OrderStatus.CANCELLED, AGENT)).rejects.toBe(introuvable);
  });
});

describe('OrderService.createv2 : paiement en ligne bloqué (30/11)', () => {
  const PHRASE = 'Le service de paiement est indisponible pour le moment.';
  const disponible = { disponible: true, fournisseur: 'paystack', motif: null, message: null, frais: null };
  const bloque = (motif: string) => ({ disponible: false, fournisseur: 'paystack', motif, message: PHRASE, frais: null });
  /** Appli d'avant Paystack, prestataire pas réglé, paiement coupé : sans rapport avec le restaurant. */
  const partout = (motif = 'MISE_A_JOUR') => () => bloque(motif);
  /** Sous-compte du restaurant manquant : connu seulement une fois le restaurant affecté. */
  const auRestaurant = (restaurantId: string | null) => (restaurantId ? bloque('RESTAURANT') : disponible);

  const enLigne = (surcharge: Ligne = {}) => aEmporter(PaymentMethod.ONLINE, surcharge);
  /** Panier non payé déjà en base : le même que `enLigne()`, enregistré il y a `minutes`. */
  const panierEnBase = (minutes: number, surcharge: Ligne = {}): Ligne =>
    enBase({
      id: 'commande-0',
      channel: OrderChannel.APP,
      type: OrderType.PICKUP,
      restaurant_id: RESTAURANT_A,
      payment_method: PaymentMethod.ONLINE,
      created_at: new Date(Date.now() - minutes * 60_000),
      address: '',
      order_items: [{ dish_id: 'plat-1', quantity: 1 }],
      relance: null,
      ...surcharge,
    });

  async function refusComplet(promesse: Promise<unknown>) {
    try {
      await promesse;
    } catch (e) {
      return e as BadRequestException;
    }
    throw new Error('La promesse devait être rejetée');
  }

  it.each(['MISE_A_JOUR', 'NON_CONFIGURE', 'DESACTIVE'])(
    '%s : la commande est enregistrée en panier non payé, le client lit la phrase',
    async (motif) => {
      const m = monter({ paiement: partout(motif) });
      const rejet = await refusComplet(m.service.createv2(CLIENT, enLigne()));

      expect(rejet).toBeInstanceOf(BadRequestException);
      expect(rejet.getResponse()).toEqual({
        statusCode: 400,
        message: PHRASE,
        error: 'Bad Request',
        code: 'PAIEMENT_INDISPONIBLE',
      });
      // Enregistrée, et c'est un brouillon : elle sonnera dans « À relancer ».
      expect(m.tx.order.create).toHaveBeenCalledTimes(1);
      const ecrit = m.tx.order.create.mock.calls[0][0].data;
      expect(ecrit).toEqual(
        expect.objectContaining({
          status: OrderStatus.PENDING,
          paied: false,
          auto: true,
          payment_method: PaymentMethod.ONLINE,
          channel: OrderChannel.APP,
        }),
      );
      expect(estBrouillon(ecrit)).toBe(true);
      // Ni « Nouvelle commande » au restaurant ni socket vers sa salle.
      expect(m.orderEvent.orderCreatedEvent).toHaveBeenCalledWith(expect.objectContaining({ brouillon: true }));
      expect(m.orderWebSocketService.emitOrderCreated).toHaveBeenCalledWith(expect.anything(), { brouillon: true });
      // Paiement bloqué : le panier est à relancer tout de suite, avec ses actions (03/12).
      expect(m.orderRelance.surCreation).toHaveBeenCalledTimes(1);
    },
  );

  it('le client appuie de nouveau sur « Payer » : le même panier n’est pas enregistré deux fois', async () => {
    const m = monter({ paiement: partout(), commandes: [panierEnBase(3)] });
    const rejet = await refusComplet(m.service.createv2(CLIENT, enLigne()));

    expect((rejet.getResponse() as Ligne).message).toBe(PHRASE);
    expect((rejet.getResponse() as Ligne).code).toBe('PAIEMENT_INDISPONIBLE');
    expect(m.tx.order.create).not.toHaveBeenCalled();
    // Refus avant toute lecture du panier : ni cadeau ni code repris une seconde fois.
    expect(m.orderHelperV2.getDishesWithDetails).not.toHaveBeenCalled();
    expect(m.orderEvent.orderCreatedEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['le panier a changé', panierEnBase(3, { order_items: [{ dish_id: 'plat-1', quantity: 2 }] })],
    ['le panier d’avant date de plus d’une demi-heure', panierEnBase(31)],
    ['le centre d’appels a ignoré le panier d’avant', panierEnBase(3, { relance: { ignore_le: new Date() } })],
    ['le panier d’avant est celui d’un autre restaurant', panierEnBase(3, { restaurant_id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb' })],
    ['le panier d’avant a été repris au téléphone', panierEnBase(3, { auto: false, status: OrderStatus.ACCEPTED })],
  ])('%s : une nouvelle commande est enregistrée', async (_nom, dejaLa) => {
    const m = monter({ paiement: partout(), commandes: [dejaLa] });
    await refusComplet(m.service.createv2(CLIENT, enLigne()));
    expect(m.tx.order.create).toHaveBeenCalledTimes(1);
  });

  it('sous-compte du restaurant manquant : lu une fois le restaurant connu, même suite', async () => {
    const m = monter({ paiement: auRestaurant });
    const rejet = await refusComplet(m.service.createv2(CLIENT, enLigne()));

    expect((rejet.getResponse() as Ligne).message).toBe(PHRASE);
    expect(m.paiementEnLigne!.disponibilite.mock.calls.map(([p]) => p.restaurantId)).toEqual([null, RESTAURANT_A]);
    expect(m.tx.order.create).toHaveBeenCalledTimes(1);

    const encore = monter({ paiement: auRestaurant, commandes: [panierEnBase(3)] });
    await refusComplet(encore.service.createv2(CLIENT, enLigne()));
    expect(encore.tx.order.create).not.toHaveBeenCalled();
  });

  it('l’en-tête de l’appli est transmis au verdict', async () => {
    const m = monter({ paiement: () => disponible });
    await m.service.createv2(CLIENT, enLigne(), OrderChannel.APP, { compatiblePaystack: true });
    expect(m.paiementEnLigne!.disponibilite).toHaveBeenCalledWith({ restaurantId: null, compatiblePaystack: true });
  });

  it('paiement disponible : la commande est rendue, aucun refus', async () => {
    const m = monter({ paiement: () => disponible, commandes: [panierEnBase(3)] });
    const commande = await m.service.createv2(CLIENT, enLigne());
    expect(commande).toEqual(expect.objectContaining({ id: 'commande-1', payment_method: PaymentMethod.ONLINE }));
    expect(m.tx.order.create).toHaveBeenCalledTimes(1);
    expect(m.prisma.order.findMany).not.toHaveBeenCalled();
  });

  it('à payer à la réception : le paiement en ligne n’est pas consulté', async () => {
    const m = monter({ paiement: partout(), reception: 'DIRECTE' });
    await m.service.createv2(CLIENT, aEmporter(PaymentMethod.OFFLINE));
    expect(m.paiementEnLigne!.disponibilite).not.toHaveBeenCalled();
    expect(m.tx.order.create).toHaveBeenCalledTimes(1);
  });

  it('panier refusé pour une autre raison : rien n’est enregistré, le client lit cette raison', async () => {
    const m = monter({ paiement: partout() });
    m.orderHelperV2.validateRestaurantChoice.mockRejectedValue(new BadRequestException('Ce restaurant est fermé.'));
    const rejet = await refusComplet(m.service.createv2(CLIENT, enLigne()));
    expect(rejet.message).toBe('Ce restaurant est fermé.');
    expect(m.tx.order.create).not.toHaveBeenCalled();
  });

  it('livraison : la même adresse n’est pas enregistrée deux fois, une autre adresse l’est', async () => {
    const maison = JSON.stringify({ title: 'Maison', address: 'Rue des Jardins', latitude: 5.35, longitude: -3.98 });
    const dejaLa = panierEnBase(3, { type: OrderType.DELIVERY, address: maison });
    const livraison = (address: string) => corps({ payment_method: PaymentMethod.ONLINE, address });

    const meme = monter({ paiement: partout(), commandes: [dejaLa] });
    await refusComplet(meme.service.createv2(CLIENT, livraison(maison)));
    expect(meme.tx.order.create).not.toHaveBeenCalled();

    const ailleurs = JSON.stringify({ title: 'Bureau', address: 'Avenue du Port', latitude: 5.3, longitude: -4.01 });
    const autre = monter({ paiement: partout(), commandes: [dejaLa] });
    await refusComplet(autre.service.createv2(CLIENT, livraison(ailleurs)));
    expect(autre.tx.order.create).toHaveBeenCalledTimes(1);
  });
});
