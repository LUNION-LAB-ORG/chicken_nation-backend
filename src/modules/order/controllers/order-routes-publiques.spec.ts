/**
 * Routes publiques de lecture avant commande (frais, itinéraire, état de la
 * livraison, conditions de commande).
 *
 * Nest déclare les routes dans l'ordre des méthodes du contrôleur. Une route
 * fixe placée APRÈS `@Get(':id')` serait prise pour un identifiant de
 * commande, et tomberait sur la garde du personnel : le site et
 * l'application recevraient un 401 au lieu de la réponse.
 */

import { CacheModule } from '@nestjs/cache-manager';
import { INestApplication, RequestMethod } from '@nestjs/common';
import { GUARDS_METADATA, METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { ConfigService } from '@nestjs/config';
import { Test } from '@nestjs/testing';
import { ThrottlerModule } from '@nestjs/throttler';
import * as request from 'supertest';
import { PrismaService } from 'src/database/services/prisma.service';
import { KkiapayService } from 'src/kkiapay/kkiapay.service';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { JwtCustomerOrStaffOptionalAuthGuard } from 'src/modules/auth/guards/jwt-customer-or-staff-optional-auth.guard';
import { JwtStrategy } from 'src/modules/auth/strategies/jwt.strategy';
import { DELIVERY_FEE_DEFAULT_GRID } from '../helpers/delivery-fee.helper';
import { KkiapayOrderListenerService } from '../listeners/kkiapay-order.listener.service';
import { OrderService } from '../services/order.service';
import { ReceiptsService } from '../services/receipts.service';
import { OrderWebSocketService } from '../websockets/order-websocket.service';
import { OrderController } from './order.controller';

const ROUTES_PUBLIQUES = [
  ['/itineraire-livraison', 'obtenirItineraireLivraison'],
  ['/frais-livraison', 'obtenirFraisLivraison'],
  ['/livraison-disponible', 'obtenirDisponibiliteLivraison'],
  ['/conditions-commande', 'obtenirConditionsCommande'],
] as const;

const methodes = Object.getOwnPropertyNames(OrderController.prototype);
const handler = (nom: string) => (OrderController.prototype as unknown as Record<string, object>)[nom];

describe('Routes publiques de commande', () => {
  it.each(ROUTES_PUBLIQUES)('GET %s est déclarée AVANT GET :id', (chemin, nom) => {
    expect(Reflect.getMetadata(PATH_METADATA, handler(nom))).toBe(chemin);
    expect(Reflect.getMetadata(METHOD_METADATA, handler(nom))).toBe(RequestMethod.GET);
    expect(methodes.indexOf(nom)).toBeGreaterThanOrEqual(0);
    expect(methodes.indexOf(nom)).toBeLessThan(methodes.indexOf('findOne'));
  });

  // Frais et itinéraire reconnaissent le client s'il est connecté (offres
  // réservées aux étudiants ou à un niveau), sans jamais le demander.
  it.each(ROUTES_PUBLIQUES)('GET %s ne demande aucune connexion', (_chemin, nom) => {
    const gardes = Reflect.getMetadata(GUARDS_METADATA, handler(nom)) ?? [];
    expect(gardes.filter((g: unknown) => g !== JwtCustomerOrStaffOptionalAuthGuard)).toEqual([]);
  });

  it('GET :id reste réservée au personnel connecté', () => {
    expect(Reflect.getMetadata(GUARDS_METADATA, handler('findOne'))).toContain(JwtAuthGuard);
  });
});

describe('OrderService.obtenirDisponibiliteLivraison', () => {
  const monter = (blocage: { disabled: boolean; message: string }) => {
    const service = Object.create(OrderService.prototype) as OrderService;
    Object.assign(service, {
      deliveryFeeHelper: { isAppDeliveryDisabled: jest.fn().mockResolvedValue(blocage) },
    });
    return service;
  };

  it('livraison ouverte : disponible, sans message', async () => {
    await expect(monter({ disabled: false, message: '' }).obtenirDisponibiliteLivraison()).resolves.toEqual({
      disponible: true,
      message: null,
    });
  });

  it('livraison coupée : le message du réglage, tel que le refus de createv2 le donnerait', async () => {
    const message = 'La livraison reprend à 18 h. Choisissez « À emporter ».';
    await expect(monter({ disabled: true, message }).obtenirDisponibiliteLivraison()).resolves.toEqual({
      disponible: false,
      message,
    });
  });
});

/**
 * Signalement du 30/11 : une offre « App uniquement » rendait gratuite la
 * livraison des commandes saisies au back-office, parce que l'aperçu des
 * frais répondait toujours pour l'application.
 */
describe('Aperçu des frais : canal des offres de livraison', () => {
  const AGENT = { id: 'agent-1', role: 'CALL_CENTER' };
  const CLIENT = { id: 'client-1' };
  const POINT = { lat: 5.35, long: -4.01 };

  const monter = (commande: { channel: string | null; auto: boolean } | null = null) => {
    const calculeFraisLivraison = jest.fn().mockResolvedValue({ montant: 1500 });
    const findUnique = jest.fn().mockResolvedValue(commande);
    const service = Object.create(OrderService.prototype) as OrderService;
    Object.assign(service, {
      orderHelper: { getClosestRestaurant: jest.fn().mockResolvedValue({ id: 'resto-1', name: 'Essai' }) },
      deliveryFeeHelper: { calculeFraisLivraison },
      mapsService: { trajetSansTrafic: jest.fn().mockResolvedValue(null) },
      prisma: { order: { findUnique } },
    });
    const canal = () => calculeFraisLivraison.mock.calls.at(-1)?.[0].channel;
    return { service, findUnique, canal };
  };

  const APERCUS = ['obtenirFraisLivraison', 'obtenirItineraireLivraison'] as const;

  it.each(APERCUS)("%s, invité ou client : offres de l'application", async (apercu) => {
    const { service, findUnique, canal } = monter();
    await service[apercu](POINT as never);
    expect(canal()).toBe('APP');
    await service[apercu](POINT as never, CLIENT as never);
    expect(canal()).toBe('APP');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each(APERCUS)("%s, personnel sur une nouvelle commande : offres du centre d'appels", async (apercu) => {
    const { service, findUnique, canal } = monter();
    await service[apercu](POINT as never, AGENT as never);
    expect(canal()).toBe('CALL_CENTER');
    expect(findUnique).not.toHaveBeenCalled();
  });

  it.each(APERCUS)("%s, personnel qui modifie une commande de l'application : ses offres restent", async (apercu) => {
    const { service, findUnique, canal } = monter({ channel: 'APP', auto: false });
    await service[apercu]({ ...POINT, order_id: 'commande-1' } as never, AGENT as never);
    expect(canal()).toBe('APP');
    expect(findUnique).toHaveBeenCalledWith({
      where: { id: 'commande-1' },
      select: { channel: true, auto: true },
    });
  });

  it('personnel qui modifie une commande saisie au téléphone, ou introuvable : centre d\'appels', async () => {
    const saisie = monter({ channel: 'CALL_CENTER', auto: false });
    await saisie.service.obtenirFraisLivraison({ ...POINT, order_id: 'commande-2' } as never, AGENT as never);
    expect(saisie.canal()).toBe('CALL_CENTER');

    const introuvable = monter(null);
    await introuvable.service.obtenirFraisLivraison({ ...POINT, order_id: 'commande-3' } as never, AGENT as never);
    expect(introuvable.canal()).toBe('CALL_CENTER');
  });

  it("un client qui nomme une commande n'en prend pas le canal, et rien n'est lu", async () => {
    const { service, findUnique, canal } = monter({ channel: 'CALL_CENTER', auto: false });
    await service.obtenirFraisLivraison({ ...POINT, order_id: 'commande-2' } as never, CLIENT as never);
    expect(canal()).toBe('APP');
    await service.obtenirFraisLivraison({ ...POINT, order_id: 'commande-2' } as never);
    expect(canal()).toBe('APP');
    expect(findUnique).not.toHaveBeenCalled();
  });
});

/**
 * Types (application et site) quand rien n'est réglé : livraison et à
 * emporter, pas de sur place ; la livraison garde le paiement à la livraison.
 */
const TYPES = {
  DELIVERY: { actif: true, paiement: 'LES_DEUX', message: null },
  PICKUP: { actif: true, paiement: 'EN_LIGNE', message: null },
  TABLE: {
    actif: false,
    paiement: 'EN_LIGNE',
    message: "La commande sur place n'est pas proposée pour le moment. Choisissez un autre mode de réception.",
  },
};

describe('OrderService.obtenirConditionsCommande', () => {
  const monter = (taux: number, reglages: Record<string, unknown>, paiementLivraison = true) => {
    const service = Object.create(OrderService.prototype) as OrderService;
    const types = paiementLivraison
      ? TYPES
      : { ...TYPES, DELIVERY: { actif: true, paiement: 'EN_LIGNE', message: null } };
    Object.assign(service, {
      orderHelperV2: {
        getTaxRate: jest.fn().mockResolvedValue(taux),
        // Types, paiement et parcours (26/11, application et site).
        reglagesCommande: jest.fn().mockResolvedValue({ types, reception: 'APRES_CONFIRMATION' }),
      },
      deliveryFeeHelper: {
        load: jest.fn().mockResolvedValue(reglages),
        isAppDeliveryDisabled: jest.fn().mockResolvedValue({ disabled: false, message: '' }),
      },
    });
    return service;
  };

  // Réglages de livraison complets, tels que DeliveryFeeHelper.load() les rend :
  // le service de livraison par restaurant n'a rien à faire dans une réponse publique.
  const reglages = (turboZonesEnabled: boolean) => ({
    turboZonesEnabled,
    grid: [
      { maxKm: null, price: 3000 },
      { maxKm: 2, price: 1000 },
    ],
    defaultService: 'TURBO',
    serviceByRestaurant: { 'restaurant-1': 'CHICKEN_NATION' },
  });

  it('le taux de createv2 et la grille facturée, sans rien d\'autre', async () => {
    const conditions = await monter(0.01, reglages(false)).obtenirConditionsCommande();
    expect(conditions).toEqual({
      taux_frais_service: 0.01,
      grille_frais: [
        { distance_max_km: 2, montant: 1000 },
        { distance_max_km: null, montant: 3000 },
      ],
      grille_frais_appliquee: true,
      paiement_livraison: { disponible: true },
      types: TYPES,
      reception: 'APRES_CONFIRMATION',
      // L'application a son propre paramétrage (ici la même doublure).
      appli: { types: TYPES, reception: 'APRES_CONFIRMATION' },
    });
    expect(JSON.stringify(conditions)).not.toMatch(/TURBO|CHICKEN_NATION|restaurant-1/);
  });

  it('paiement à la livraison : suit le paiement réglé pour la livraison, comme la création', async () => {
    expect((await monter(0.01, reglages(false), true).obtenirConditionsCommande()).paiement_livraison).toEqual({
      disponible: true,
    });
    expect((await monter(0.01, reglages(false), false).obtenirConditionsCommande()).paiement_livraison).toEqual({
      disponible: false,
    });
  });

  it('zones du livreur actives : grille signalée non appliquée', async () => {
    const conditions = await monter(0.01, reglages(true)).obtenirConditionsCommande();
    expect(conditions.grille_frais_appliquee).toBe(false);
  });

  it('taux illisible (réglage mal saisi) : null, le site écrit « calculés au paiement »', async () => {
    const conditions = await monter(Number.NaN, reglages(false)).obtenirConditionsCommande();
    expect(conditions.taux_frais_service).toBeNull();
  });
});

/**
 * Chaîne HTTP réelle : vraie garde du personnel (stratégie passeport `jwt`
 * avec un secret de test), vrai cache cloisonné du contrôleur. Prouve sans
 * redémarrer l'API de test que la route publique répond sans jeton, et que
 * `GET /orders/:id` reste fermée.
 */
describe('GET /orders/conditions-commande, chaîne HTTP', () => {
  let app: INestApplication;
  const ID_COMMANDE = '33333333-3333-4333-8333-333333333333';
  const reponse = {
    taux_frais_service: 0.01,
    grille_frais: DELIVERY_FEE_DEFAULT_GRID.map((p) => ({ distance_max_km: p.maxKm, montant: p.price })),
    grille_frais_appliquee: false,
    paiement_livraison: { disponible: true },
  };
  const service = {
    obtenirConditionsCommande: jest.fn(),
    obtenirFraisLivraison: jest.fn(),
    findById: jest.fn(),
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({
      imports: [CacheModule.register(), ThrottlerModule.forRoot([{ ttl: 60_000, limit: 60 }])],
      controllers: [OrderController],
      providers: [
        JwtStrategy,
        { provide: ConfigService, useValue: { get: () => 'secret-de-test' } },
        { provide: PrismaService, useValue: {} },
        { provide: OrderService, useValue: service },
        { provide: KkiapayService, useValue: {} },
        { provide: ReceiptsService, useValue: {} },
        { provide: OrderWebSocketService, useValue: {} },
        { provide: KkiapayOrderListenerService, useValue: {} },
      ],
    }).compile();

    app = moduleRef.createNestApplication();
    await app.listen(0, '127.0.0.1');
  });

  afterAll(async () => {
    app.getHttpServer().closeAllConnections();
    await app.close();
  });

  beforeEach(() => {
    jest.resetAllMocks();
    service.obtenirConditionsCommande.mockResolvedValue(reponse);
  });

  it('répond 200 sans jeton, avec les conditions du service', async () => {
    const res = await request(app.getHttpServer()).get('/orders/conditions-commande').expect(200);
    expect(res.body).toEqual(reponse);
    expect(service.obtenirConditionsCommande).toHaveBeenCalledTimes(1);
  });

  it('un jeton invalide (client déconnecté, jeton périmé) ne la ferme pas', async () => {
    await request(app.getHttpServer())
      .get('/orders/conditions-commande')
      .set('Authorization', 'Bearer jeton-invalide')
      .expect(200);
  });

  it('frais de livraison : 200 sans jeton et avec un jeton invalide, traité en invité', async () => {
    service.obtenirFraisLivraison.mockResolvedValue({ montant: 1500 });

    await request(app.getHttpServer()).get('/orders/frais-livraison?lat=5.3&long=-4').expect(200);
    await request(app.getHttpServer())
      .get('/orders/frais-livraison?lat=5.4&long=-4')
      .set('Authorization', 'Bearer jeton-invalide')
      .expect(200);

    expect(service.obtenirFraisLivraison).toHaveBeenCalledTimes(2);
    for (const [, principal] of service.obtenirFraisLivraison.mock.calls) expect(principal).toBeUndefined();
  });

  it('GET /orders/:id répond toujours 401 sans jeton, sans lire la commande', async () => {
    await request(app.getHttpServer()).get(`/orders/${ID_COMMANDE}`).expect(401);
    expect(service.findById).not.toHaveBeenCalled();
  });
});
