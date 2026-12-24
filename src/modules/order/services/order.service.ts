import { assertDishesNotComposable } from 'src/common/utils/dish-availability.util';
import { AlertesService, CodeAlerte } from 'src/modules/alertes/alertes.service';
import {
  acheminementInterpelle,
  courseTresLongue,
  ecartTarifInexplique,
  pointExploitable,
  TOLERANCE_FCFA,
} from 'src/modules/order/helpers/livraison-controles';
import { parIdentifiantOuReference } from 'src/common/utils/identifiant.util';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
} from '@nestjs/common';
import { estBloque, MESSAGE_COMMANDE_CLIENT_BLOQUE } from 'src/modules/customer/client-bloque.rules';
import {
  Customer,
  DeliveryService,
  EntityStatus,
  Order,
  OrderStatus,
  OrderType,
  PaiementStatus,
  PaymentMethod,
  Prisma,
  User,
  UserRole,
} from '@prisma/client';
import { format, startOfMonth, differenceInMinutes } from 'date-fns';
import { fr } from 'date-fns/locale';
import * as ExcelJS from 'exceljs';
import type { Request } from 'express';
import { QueryResponseDto } from 'src/common/dto/query-response.dto';
import { GenerateDataService } from 'src/common/services/generate-data.service';
import { PrismaService } from 'src/database/services/prisma.service';
import { CreateOrderDto } from '../dto/create-order.dto';
import { FraisLivraisonDto } from '../dto/frais-livrasion.dto';
import { QueryOrderCustomerDto, QueryOrderDto } from '../dto/query-order.dto';
import { OrderUpdatedDto, UpdateOrderDto } from '../dto/update-order.dto';
import { OrderEvent } from '../events/order.event';
import { OrderHelper } from '../helpers/order.helper';
import { OrderWebSocketService } from '../websockets/order-websocket.service';
import { OrderV2Helper } from '../helpers/orderv2.helper';
import { DeliveryFeeHelper } from '../helpers/delivery-fee.helper';
import { DeliveryOfferService } from 'src/modules/delivery-offer/services/delivery-offer.service';
import { MapsService } from 'src/modules/maps/maps.service';
import { CourseOfferStatus, PromoCodeUsageStatus, RewardType, RewardStatus, OrderChannel } from '@prisma/client';
import { OrderCreateDto, OrderItemDto } from '../dto/order-create.dto';
import { VoucherService } from 'src/modules/voucher/voucher.service';
import { PromoCodeService } from 'src/modules/promo-code/promo-code.service';
import { TwilioService } from 'src/twilio/services/twilio.service';
import { RESTAURANT_COMMANDE_SELECT } from 'src/modules/restaurant/constantes/restaurant-public.select';
import { CLIENT_COMMANDE_SELECT } from '../constantes/client-commande.select';
import { assertCanAccessRestaurant } from '../helpers/restaurant-scope.helper';
import { PAYMENT_AMOUNT_TOLERANCE } from 'src/modules/paiements/helpers/encaissement.helper';
import { sansIdentifiantsPush } from '../helpers/identifiants-push.helper';
import { assietteDesRemises, formaterFrancs, LigneAssiette, masquerCode, normaliserCode } from '../helpers/coupon.helper';
import { idsMenusEtudiants, partRemisable } from '../helpers/menus-etudiants.rules';
import {
  ConsommationCoupon,
  CouponResolu,
  OrderCouponService,
  ReconsommationCoupon,
  RetraitCoupon,
} from './order-coupon.service';
import {
  ANNULEE_PAR_CLIENT,
  ANNULEE_PAR_CLIENT_SUPPRIMEE_WHERE,
  BROUILLON_WHERE,
  PANIER_ANNULE_PAR_CLIENT_WHERE,
  estBrouillon,
  estPanierAnnuleParClient,
  peutVoirLesBrouillons,
} from '../helpers/brouillons.rules';
import { PAS_PANIER_ANNULE_PAR_CLIENT_WHERE } from '../helpers/annulation-client.rules';
import { DisponibilitePaiementEnLigne, PaiementEnLigneService } from 'src/paystack/paiement-en-ligne.service';
import {
  CODE_PAIEMENT_INDISPONIBLE,
  PANIERS_COMPARES,
  PANIER_RECENT_SELECT,
  dejaEnregistre,
  paniersRecentsWhere,
} from '../helpers/paiement-bloque.rules';
import { motifRefusModification, peutModifierCommande } from '../helpers/modification-commande.rules';
import { changeDeClient, motifRefusChangementClient } from '../helpers/changement-client.rules';
import { nomSurLaCommande } from '../helpers/nom-client.helper';
import { heureDeLaCommande } from '../helpers/heure-commande.rules';
import { canalDeLApercu, clientDeLApercu } from '../helpers/client-apercu-frais.rules';
import { OrderRelanceService } from './order-relance.service';
import {
  DetachementCommandeService,
  DetachementPrevu,
} from 'src/modules/course/services/detachement-commande.service';
import { quitteLaLivraison } from 'src/modules/course/helpers/detachement-commande.rules';
import {
  CanalOffre,
  ajouterAuEt,
  canalDeSaisie,
  canalDesOffres,
  conditionsFiltreSource,
  libelleSource,
} from '../helpers/canal-commande.rules';
import { ConditionsCommande, conditionsCommandePubliques } from '../helpers/conditions-commande.rules';
import { noteDeCommande } from '../helpers/note-commande.rules';
import { parcoursCommande, ParcoursCommande, refusCommande } from '../helpers/reglages-commande.rules';
import { A_CONFIRMER_WHERE, REFUS_PAIEMENT_SITE, siteOuRepere } from '../helpers/paiement-livraison.rules';
import {
  cadeauxDesLignes,
  cadeauxRefactures,
  memesArticles,
  reprendreCadeaux,
} from '../helpers/cadeaux-reactivation.helper';
import { referenceCommandeLibre } from '../helpers/reference-commande';
import {
  LETTRES_ACCENTUEES,
  LETTRES_NUES,
  conditionRecherche,
  lireRecherche,
  motifsDuNom,
  motsDeRecherche,
} from '../helpers/recherche-commande.rules';
import { coordonneesMasquees } from 'src/common/securite/masquer-contacts.interceptor';
import {
  libelleReservation,
  messagePlatsReserves,
  PlatAudience,
  platsHorsAudience,
} from 'src/modules/menu/utils/dish-audience.util';

/** Journal de la relance : de quelle annulation vient la réactivation. */
function annotationReactivation(commande: Pick<Order, 'cancelled_at' | 'cancelled_reason'>): string {
  const le = commande.cancelled_at
    ? ` le ${format(commande.cancelled_at, 'dd/MM', { locale: fr })} à ${format(commande.cancelled_at, 'HH:mm', { locale: fr })}`
    : '';
  const motif = commande.cancelled_reason?.trim() ? ` (motif : ${commande.cancelled_reason.trim()})` : '';
  return `Annulée par le client${le}${motif}, réactivée`;
}

/**
 * Assiette des remises d'une commande à partir de ses lignes ENREGISTRÉES
 * (modification sans renvoi des articles) : prix figé du plat et de ses options
 * de menu composable, suppléments à la carte exclus. Même règle que
 * `assietteDesRemises` sur des articles recalculés.
 *
 * `unit_price` n'existe que depuis le 06/08 : une ligne plus ancienne n'en a
 * pas, et une assiette à zéro ferait refuser le coupon (« sans réduction »)
 * sur un panier plein. Repli sur le prix du plat au catalogue (toujours inclus
 * par `findById`). Une ligne offerte garde son 0 F : seul un prix absent se
 * replie.
 */
function assietteDesLignes(
  lignes: {
    dish_id: string;
    quantity: number;
    unit_price?: number | null;
    options?: unknown;
    dish?: { price?: number | null } | null;
  }[],
): LigneAssiette[] {
  return lignes.map((l) => {
    // Choix retenus tels qu'enregistrés par `resoudreSelection` (`price_delta`).
    const options = Array.isArray(l.options) ? (l.options as { price_delta?: number }[]) : [];
    const optionsUnitaire = options.reduce((t, o) => t + (Number(o?.price_delta) || 0), 0);
    const unitaire = Number(l.unit_price ?? l.dish?.price ?? 0) || 0;
    return { dish_id: l.dish_id, quantity: l.quantity, price: unitaire + optionsUnitaire };
  });
}

/**
 * Total réel d'une ligne enregistrée (plat, options, suppléments). Une ligne
 * d'avant le 06/08 n'a pas `line_total` : repli sur son prix et ses options.
 */
function totalDeLigne(l: {
  quantity: number;
  line_total?: number | null;
  unit_price?: number | null;
  options_price?: number | null;
  dish?: { price?: number | null } | null;
}): number {
  if (l.line_total !== null && l.line_total !== undefined) return Number(l.line_total) || 0;
  const unitaire = Number(l.unit_price ?? l.dish?.price ?? 0) || 0;
  return unitaire * l.quantity + (Number(l.options_price) || 0);
}

/**
 * Adresse d'une commande, comparable : le texte JSON que le site enregistre
 * et que le formulaire du back office renvoie tel quel (espaces du bord
 * ignorés), ou un objet d'une donnée plus ancienne.
 */
const texteAdresse = (adresse: unknown): string =>
  typeof adresse === 'string' ? adresse.trim() : JSON.stringify(adresse ?? '');

/**
 * Texte montré à l'agent quand un panier réactivé perd sa remise : le coupon
 * ne pouvait plus être consommé. Il doit annoncer le nouveau total au client.
 */
export function avertissementReprise(coupon: ReconsommationCoupon, total: number): string {
  const nature =
    coupon.type === 'VOUCHER' ? 'le bon' : coupon.type === 'PROMO_CODE' ? 'le code promo' : 'le code';
  const code = coupon.code ? ` ${coupon.type === 'VOUCHER' ? masquerCode(coupon.code) : coupon.code}` : '';
  const raison = coupon.raison?.trim() ? ` ${coupon.raison.trim()}` : '';
  return (
    `Commande reprise sans la réduction de ${formaterFrancs(coupon.remise)} F : ${nature}${code} ne peut plus être utilisé.` +
    `${raison} Nouveau total : ${formaterFrancs(total)} F, à annoncer au client.`
  );
}

/**
 * Texte montré à l'agent quand un panier réactivé avec des articles modifiés
 * facture un cadeau que l'annulation avait rendu au client. Le total n'est
 * cité que s'il ne l'est pas déjà par l'avertissement du coupon.
 *
 * `rendus` faux : commande du site à payer à la livraison reprise (sans
 * annulation) avec d'autres articles. Le cadeau n'a pas été rendu, il est
 * seulement facturé désormais : l'agent l'annonce au client avec le
 * nouveau total.
 */
export function avertissementCadeaux(noms: string[], total: number, avecTotal: boolean, rendus = true): string {
  const liste = noms.join(', ');
  const phrase = !rendus
    ? noms.length > 1
      ? `Les articles ont changé : les cadeaux offerts (${liste}) sont désormais facturés au prix de la carte.`
      : `Les articles ont changé : le cadeau offert (${liste}) est désormais facturé au prix de la carte.`
    : noms.length > 1
      ? `Les cadeaux offerts (${liste}) ont été rendus au client à l'annulation : ils sont facturés au prix de la carte sur la commande reprise.`
      : `Le cadeau offert (${liste}) a été rendu au client à l'annulation : il est facturé au prix de la carte sur la commande reprise.`;
  return avecTotal ? `${phrase} Nouveau total : ${formaterFrancs(total)} F, à annoncer au client.` : phrase;
}

@Injectable()
export class OrderService {
  private readonly logger = new Logger(OrderService.name);
  constructor(
    private readonly alertes: AlertesService,
    private prisma: PrismaService,
    private generateDataService: GenerateDataService,
    private orderHelper: OrderHelper,
    private orderHelperV2: OrderV2Helper,
    private readonly deliveryFeeHelper: DeliveryFeeHelper,
    private readonly deliveryOfferService: DeliveryOfferService,
    private orderEvent: OrderEvent,
    private readonly orderWebSocketService: OrderWebSocketService,
    private voucherService: VoucherService,
    private promoCodeService: PromoCodeService,
    private twilioService: TwilioService,
    private readonly mapsService: MapsService,
    private readonly orderCoupon: OrderCouponService,
    private readonly orderRelance: OrderRelanceService,
    // Commande à livrer passée à emporter ou sur place : retirée de sa course (module course).
    private readonly detachementCommande?: DetachementCommandeService,
    // Paiement en ligne (25/11) : interrupteur, prestataire, sous-compte du restaurant.
    @Optional() private readonly paiementEnLigne?: PaiementEnLigneService,
  ) { }

  /** Référence `ORD-AAMMJJ-NNNNN` pas encore prise (tirage au hasard, doublons possibles dans la journée). */
  private referenceLibre(generer: () => string): Promise<string> {
    return referenceCommandeLibre(generer, async (reference) =>
      !!(await this.prisma.order.findUnique({ where: { reference }, select: { id: true } })),
    );
  }

  /**
   * `canal` : APP pour l'application, WEB pour le site. Il ne vient que d'un
   * en-tête déclaratif et ne donne aucun droit. Depuis le 26/11, les deux
   * suivent les mêmes réglages (`controlerCommandeClient`).
   */
  async createv2(
    customer_id: string,
    createOrderDto: OrderCreateDto,
    canal: OrderChannel = OrderChannel.APP,
    options: { compatiblePaystack?: boolean } = {},
  ): Promise<Order> {
    const {
      items, address, restaurant_id, type, code_promo, date, fullname, phone, email, payment_method, points,
      delivery_service: overrideDeliveryService,
    } = createOrderDto;
    // Note de la commande (26/11) : l'appli y écrit pour qui est la commande
    // quand le client commande pour une autre personne.
    const note = noteDeCommande(createOrderDto.note);

    // Application et site (26/11), même réglage : type de commande proposé,
    // moyen de paiement permis, et parcours d'une commande à payer à la
    // réception, directe ou après confirmation (`reglages-commande.rules.ts`).
    const parcours = await this.controlerCommandeClient(canal, customer_id, payment_method, type);

    // 🚫 Livraison désactivée pour l'app (réglage backoffice temporaire).
    // createv2 = chemin EXCLUSIF de l'app → ne bloque jamais le call center.
    if (type === OrderType.DELIVERY) {
      const block = await this.deliveryFeeHelper.isAppDeliveryDisabled();
      if (block.disabled) {
        throw new BadRequestException(block.message);
      }
    }

    // Paiement en ligne bloqué (30/11) : la commande est QUAND MÊME enregistrée,
    // comme un panier non payé, pour que le centre d'appels rappelle le client
    // (« À relancer »). Le client lit seulement que le service de paiement est
    // indisponible (refus en fin de méthode). Premier passage, avant toute
    // lecture du panier : ce qui ne dépend pas du restaurant (paiement coupé,
    // prestataire pas réglé, appli trop ancienne). Le sous-compte du restaurant
    // est lu au 4 bis, une fois le restaurant connu.
    const enLigne = (payment_method ?? PaymentMethod.OFFLINE) === PaymentMethod.ONLINE;
    const demandePaiement = {
      compatiblePaystack: !!options.compatiblePaystack,
      customer_id,
      canal,
      type,
      restaurant_id,
      items,
      address,
    };
    let blocage = enLigne ? await this.paiementBloque({ ...demandePaiement, restaurantId: null }) : null;

    // RG-02 — NON-CUMUL des avantages : sur une même commande le client utilise
    // SOIT ses points de fidélité, SOIT un seul coupon (code promo / bon d'achat),
    // jamais les deux. Blocage serveur (l'UI bloque aussi en amont). `code_promo`
    // ne porte qu'UN code → la contrainte « un seul coupon » est structurelle.
    const wantsPoints = (points ?? 0) > 0;
    const wantsCoupon = typeof code_promo === 'string' && code_promo.trim() !== '';
    if (wantsPoints && wantsCoupon) {
      throw new BadRequestException(
        'Non-cumul : utilisez soit vos points, soit un coupon, pas les deux',
      );
    }

    // 1. Gestion de la Date (Le format ISO géré par le nouveau DTO)
    let finalDate = date && typeof date === 'string' ? new Date(date) : new Date();

    // 2. Client
    const customerData = await this.orderHelperV2.resolveCustomerData({
      customer_id, fullname, phone, email,
    });

    // 3. Récupération globale des Plats & Calculs
    const dishIds = items.map((item) => item.dish_id);
    const dishesWithDetails = await this.orderHelperV2.getDishesWithDetails(dishIds);

    // Cadeaux (GIFT) : valider les lignes-cadeau AVANT le calcul (appartenance, gratté,
    // non expiré, plat correspondant). On récupère les index → pricing à 0 fr +
    // claim atomique dans la transaction. La consommation réelle se fait dans la txn.
    const gifts = await this.validateGiftLines(items, customerData.customer_id);

    // Plats réservés à une audience : refusés au client, avant tout calcul et
    // tout paiement. Les lignes-cadeau validées ci-dessus sont exemptées.
    this.controlerPlatsReserves(items, dishesWithDetails, customerData, {
      personnel: false,
      lignesCadeau: gifts.dishLineIndexes,
    });

    // Ton algorithme ajusté !
    // On passe `type` pour faire respecter `available_order_types` côté serveur :
    // un plat marqué "pas à livrer" ne doit pas pouvoir être commandé en DELIVERY
    // même via payload direct.
    const { orderItems, netAmount, totalDishes, totalDishesEtOptions } = await this.orderHelperV2.calculateOrderDetails(items, dishesWithDetails, type, gifts.dishLineIndexes, gifts.suppByLine);
    void totalDishes;

    // Pour le ciblage par plat/catégorie d'un code promo, on transmet la liste
    // simplifiée des items (dish_id, quantity, prix unitaire).
    //
    // ASSIETTE (10/08) : le prix retenu inclut désormais les OPTIONS du menu
    // composable. Un burger à 3 000 pris en format Menu à 2 000 vaut 5 000 pour
    // le client : lui remiser 20 % de 3 000 seulement serait incompréhensible,
    // d'autant qu'une remise « sur tout » porte, elle, sur le panier entier.
    // Les suppléments à la carte restent hors assiette, comme avant.
    const promoItems = orderItems.map((oi) => ({
      dish_id: oi.dish_id,
      quantity: oi.quantity,
      price: oi.dishPrice + (oi.optionsUnitPrice ?? 0),
    }));
    // MENUS ÉTUDIANTS (24/12) : ni bon, ni code promo, ni points sur eux. Les
    // trois réductions portent sur le reste du panier (menus-etudiants.rules).
    const remisable = partRemisable({
      netAmount,
      lignes: orderItems.map((oi) => ({ dish_id: oi.dish_id, total: oi.lineTotal })),
      assiette: promoItems,
      menusEtudiants: idsMenusEtudiants(dishesWithDetails),
    });
    const promoResult = await this.orderHelperV2.applyPromoCode(
      code_promo,
      customerData.customer_id,
      remisable.montant,
      remisable.assiette,
      remisable.menusEtudiants,
    );
    const promoDiscount = promoResult.discount;

    // Remise des points de fidélité, et points qu'elle coûte réellement (ce
    // sont eux que la commande enregistre, donc eux qui seront retirés).
    const fidelite = await this.orderHelper.remiseFidelite({
      customer_id: customerData.customer_id,
      total_points: customerData.total_points,
      points,
      netAmount: remisable.montant, // plafond anti-abus (% du panier hors menus étudiants)
      autresRemises: promoDiscount,
    });
    const loyaltyFee = fidelite.remise;

    // ==========================================
    // 4. LE MOTEUR DE ROUTAGE DES RESTAURANTS
    // ==========================================
    let restaurant: any = null;
    let delivery: any = null;
    let finalDeliveryFee = 0;
    let deliveryFeeBase = 0;   // frais de livraison PLEIN (avant offre) — bilan
    let deliveryDiscount = 0;  // remise de l'offre appliquée sur le frais

    if (type === OrderType.DELIVERY) {
      // 📍 LIVRAISON : Attribution automatique selon la distance et le stock
      if (!address) throw new BadRequestException("L'adresse est obligatoire pour une livraison.");
      const addressData = await this.orderHelperV2.validateAddress(address);

      restaurant = await this.orderHelperV2.findEligibleDeliveryRestaurant(addressData, dishIds);
      // Frais TOUJOURS calculé côté serveur (autoritaire) : on ne fait PAS confiance au
      // delivery_fee envoyé par l'app (intégrité). On en tire le frais facturé + le frais
      // PLEIN (avant offre) + la remise → bilan fiable, source unique.
      delivery = await this.deliveryFeeHelper.calculeFraisLivraison({
        lat: addressData.latitude,
        long: addressData.longitude,
        restaurant,
        // Application et site : offres « App uniquement » et « Les deux ».
        channel: canalDesOffres({ channel: canal }),
        orderAmount: netAmount,
        customerId: customerData.customer_id,
        dishIds,
      });
      finalDeliveryFee = delivery.montant;
      deliveryFeeBase = delivery.original_montant ?? delivery.montant;
      deliveryDiscount = delivery.discount ?? 0;

    } else {
      // 🛍️ EMPORTER & TABLE : Vérification stricte du choix du client
      if (!restaurant_id) throw new BadRequestException("Le choix du restaurant est obligatoire pour ce type de commande.");

      restaurant = await this.orderHelperV2.validateRestaurantChoice(restaurant_id, dishIds);
      finalDeliveryFee = 0; // Pas de frais de livraison
    }

    // 4 bis. Paiement en ligne, second passage : le restaurant est connu, son
    // sous-compte Paystack peut manquer. Même suite que le premier passage.
    if (enLigne && !blocage) {
      blocage = await this.paiementBloque({ ...demandePaiement, restaurantId: restaurant.id });
    }

    // 5. Calcul Final des Totaux
    const discount = promoDiscount + loyaltyFee;
    const totalAfterDiscount = netAmount - discount;
    const tax = await this.orderHelperV2.calculateTax(netAmount);
    const totalAmount = totalAfterDiscount + tax + finalDeliveryFee;

    const orderNumber = await this.referenceLibre(() => this.orderHelperV2.generateOrderReference());

    // À payer à la réception (26/11, réglage du back-office, application et
    // site). « Directe » : la commande va au restaurant, donc ACCEPTÉE dès la
    // création, comme une commande saisie par le personnel (cloche, points,
    // promotion : `orderCreatedEventListener` les traite à la création).
    // « Après confirmation » : elle reste en attente et porte le repère
    // `a_confirmer`, le centre d'appels la confirme d'abord.
    const next_status = parcours.directe
      ? OrderStatus.ACCEPTED
      : this.orderHelperV2.getOrderStatus(payment_method ?? PaymentMethod.OFFLINE, type);
    // 6. Sauvegarde en Base de données
    const order = await this.prisma.$transaction(async (prisma) => {
      const created = await prisma.order.create({
        data: {
          type,
          fullname: customerData.fullname,
          phone: customerData.phone,
          email: customerData.email,
          // Points effectivement consommés par la remise, pas ceux demandés.
          ...(loyaltyFee > 0 && { points: fidelite.points }),
          customer: { connect: { id: customerData.customer_id } },
          restaurant: { connect: { id: restaurant.id } },
          reference: orderNumber,
          // Code de récupération, posé dès la création : le client peut le voir
          // immédiatement dans l'application, quel que soit le mode de commande.
          recovery_code: this.generateDataService.generateRecoveryCode(),
          address: address ?? '',
          delivery_fee: Number(finalDeliveryFee),
          delivery_fee_base: Number(deliveryFeeBase),
          delivery_discount: Number(deliveryDiscount),
          // Distance ayant servi à facturer, pour pouvoir vérifier après coup.
          delivery_distance_km: delivery?.distance_exacte ?? delivery?.distance ?? null,
          // Override client/admin > auto-détection zone > fallback TURBO
          delivery_service: overrideDeliveryService ?? (delivery ? delivery.service : DeliveryService.TURBO),
          zone_id: delivery?.zone_id,
          tax: Number(tax),
          discount: Number(discount),
          // Persister le code promo / voucher SAISI lorsqu'il a réellement
          // appliqué une réduction (promoResult.type != null). Sans ça, le
          // backoffice affichait « Réduction » sans en donner la raison
          // (le détail/drawer lit order.code_promo → « Réduction · Code XXX »).
          ...(promoResult.type && code_promo ? { code_promo } : {}),
          ...(note && { note }),
          net_amount: Number(netAmount),
          amount: Number(totalAmount),
          date: finalDate,
          time: finalDate.toISOString().split('T')[1].substring(0, 5),
          payment_method: payment_method ?? PaymentMethod.OFFLINE,
          status: next_status,
          ...(next_status === OrderStatus.ACCEPTED && { accepted_at: new Date() }),
          paied: false,
          auto: true,
          channel: canal,
          a_confirmer: parcours.aConfirmer,
          order_items: {
            create: orderItems.map((item) => ({
              dish_id: item.dish_id,
              quantity: item.quantity,
              amount: item.amount,
              // Prix figé : ce que le client a payé pour cette ligne, quoi
              // qu'il advienne du catalogue ensuite.
              unit_price: item.dishPrice,
              options_price: item.supplementsPrice,
              line_total: item.lineTotal,
              epice: item.epice,
              supplements: item.supplements,
              // Choix du menu composable, figés : la cuisine et le reçu doivent
              // savoir quelle sauce et quel format ont été commandés.
              options: item.options ?? [],
            })),
          },
          entity_status: EntityStatus.ACTIVE,
        },
        include: {
          order_items: { include: { dish: true } },
          customer: { select: { id: true, first_name: true, last_name: true, phone: true, email: true, image: true } },
          // Liste blanche : cette réponse part au CLIENT et sur les sockets.
          // La clé Turbo lue plus haut pour les frais reste interne (variable
          // locale `restaurant`), elle n'a rien à faire dans la commande rendue.
          restaurant: { select: RESTAURANT_COMMANDE_SELECT },
          paiements: true,
        },
      });

      // Consommer les cadeaux : claim ATOMIQUE SCRATCHED→CONSUMED lié à CETTE commande.
      // Si un cadeau a été utilisé entre-temps (course concurrente / autre commande),
      // count===0 → on annule TOUTE la commande (rollback) → exactly-once garanti.
      for (const reward_id of gifts.rewardIds) {
        const claim = await prisma.reward.updateMany({
          where: {
            id: reward_id,
            customer_id: customerData.customer_id,
            type: RewardType.GIFT,
            status: RewardStatus.SCRATCHED,
            // Un cadeau expiré entre la vérification et le claim est refusé aussi.
            OR: [{ expires_at: null }, { expires_at: { gt: new Date() } }],
          },
          data: {
            status: RewardStatus.CONSUMED,
            order_id: created.id,
            consumed_at: new Date(),
            updated_at: new Date(),
          },
        });
        if (claim.count === 0) {
          throw new BadRequestException('Ce cadeau a déjà été utilisé.');
        }
      }

      return created;
    });

    // Enregistrer l'usage du code promo ou voucher
    if (code_promo && order && promoDiscount > 0) {
      try {
        if (promoResult.type === 'PROMO_CODE' && promoResult.promoCodeId) {
          // C'est un code promo → enregistrer l'usage dans PromoCodeUsage
          await this.promoCodeService.recordUsage(
            promoResult.promoCodeId,
            customerData.customer_id,
            order.id,
            Number(promoDiscount),
          );
        } else if (promoResult.type === 'VOUCHER') {
          // C'est un voucher → consommer le voucher
          await this.voucherService.redeemVoucher(code_promo, customerData.customer_id, {
            orderId: order.id,
            amount: Number(promoDiscount),
          });
        }
      } catch (error) {
        this.logger.error(`Erreur lors de l'enregistrement de l'usage du code ${code_promo}: ${error.message}`);
      }
    }
    // Enregistrer l'usage de l'offre de livraison appliquée (pour les limites).
    if (order && delivery?.offer_id) {
      try {
        await this.deliveryOfferService.recordUsage(
          delivery.offer_id,
          customerData.customer_id,
          order.id,
          Number(delivery.discount ?? 0),
          PromoCodeUsageStatus.ACTIVE,
        );
        await this.prisma.deliveryOffer.update({
          where: { id: delivery.offer_id },
          data: { usage_count: { increment: 1 } },
        });
      } catch (error) {
        this.logger.error(
          `Erreur enregistrement usage offre livraison: ${error.message}`,
        );
      }
    }

    // Envoyer l'événement de création de commande
    this.orderEvent.orderCreatedEvent({
      order,
      expo_token: customerData.expo_token,
      loyalty_level: customerData.loyalty_level,
      // Assiette homogène avec celle des remises : options comprises.
      totalDishes: totalDishesEtOptions,
      orderItems: promoItems,
      // Panier non payé : pas de notification « Nouvelle commande » au
      // restaurant, elle partira au paiement (KKiaPay réémet la création).
      // Commande du site à confirmer : elle partira à la reprise au téléphone.
      // Ni l'un ni l'autre ne reçoit « Commande confirmée ! » à la création.
      brouillon: estBrouillon(order),
    });

    // Contrôles de livraison : tarif, acheminement, distance. Fire-and-forget,
    // ils ne peuvent pas faire échouer la commande qu'ils examinent.
    void this.signalerAnomalieLivraison(order);

    // Émettre l'événement WebSocket de création de commande. Un panier payable
    // en ligne et non payé, ou une commande du site à confirmer, est un
    // BROUILLON : les restaurants ne le reçoivent pas, le back office n'en
    // reçoit qu'une charge réduite. createv2 est le seul chemin qui crée des
    // brouillons.
    this.orderWebSocketService.emitOrderCreated(order, { brouillon: estBrouillon(order) });
    // À relancer dès maintenant (03/12) : le centre d'appels voit le panier et
    // ses actions tout de suite ; le son, lui, suit le délai des Paramètres.
    if (estBrouillon(order)) void this.orderRelance.surCreation(order.id);

    // Paiement en ligne bloqué : la commande est enregistrée (elle sonnera dans
    // « À relancer »), mais le client ne peut pas la payer. La réponse reste un
    // refus : une appli d'avant Paystack ouvrirait sinon KKiaPay sur une
    // commande rendue normalement.
    if (blocage) {
      this.logger.warn(
        `Paiement en ligne indisponible (${blocage.motif}) : commande ${order.reference} enregistrée pour le centre d'appels`,
      );
      throw this.refusPaiementIndisponible(blocage);
    }

    return order;
  }

  /** Refus rendu au client quand le paiement en ligne est bloqué : la phrase du client et un code. */
  private refusPaiementIndisponible(blocage: DisponibilitePaiementEnLigne): BadRequestException {
    return new BadRequestException({
      statusCode: 400,
      message: blocage.message,
      error: 'Bad Request',
      code: CODE_PAIEMENT_INDISPONIBLE,
    });
  }

  /**
   * PAIEMENT EN LIGNE BLOQUÉ (30/11, `paiement-bloque.rules.ts`). Rend le
   * verdict quand le paiement en ligne ne peut pas se faire, sinon null (la
   * commande suit son cours).
   *
   * Bloqué, le panier sera enregistré quand même. Sauf s'il l'est déjà : le
   * client garde son panier et appuie plusieurs fois sur « Payer ». Le même
   * panier non payé, enregistré depuis peu, n'est pas écrit une seconde fois :
   * refus immédiat, avec la même phrase.
   */
  private async paiementBloque(params: {
    restaurantId: string | null;
    compatiblePaystack: boolean;
    customer_id: string;
    canal: OrderChannel;
    type: OrderType;
    restaurant_id?: string;
    items: OrderItemDto[];
    address?: string;
  }): Promise<DisponibilitePaiementEnLigne | null> {
    if (!this.paiementEnLigne) return null;
    const verdict = await this.paiementEnLigne.disponibilite({
      restaurantId: params.restaurantId,
      compatiblePaystack: params.compatiblePaystack,
    });
    if (verdict.disponible) return null;

    const recents = await this.prisma.order.findMany({
      where: paniersRecentsWhere({
        customer_id: params.customer_id,
        canal: params.canal,
        type: params.type,
        restaurant_id: params.restaurant_id,
        maintenant: new Date(),
      }),
      orderBy: { created_at: 'desc' },
      take: PANIERS_COMPARES,
      select: PANIER_RECENT_SELECT,
    });
    if (dejaEnregistre({ type: params.type, lignes: params.items, adresse: params.address }, recents)) {
      throw this.refusPaiementIndisponible(verdict);
    }
    return verdict;
  }

  /**
   * Commande de l'application ou du site (26/11, même réglage) :
   *  1. le site dit toujours son moyen de paiement (ONLINE ou OFFLINE) ;
   *  2. le type doit être proposé, coupure temporaire de la livraison comprise ;
   *  3. le moyen de paiement doit être permis pour ce type ;
   *  4. à payer à la réception, le réglage décide : directe au restaurant, ou
   *     après confirmation du centre d'appels (`paiement-livraison.rules.ts`).
   *     Dans ce dernier cas, une seule commande à confirmer à la fois par
   *     client, comme pour le site depuis le 19/10.
   *
   * Une commande à confirmer n'est pas vue du restaurant : le centre d'appels
   * appelle le client, puis la transmet ou l'annule. Depuis un formulaire
   * public, c'est la porte ouverte aux fausses commandes : d'où la limite
   * d'une seule à la fois, qui ferme aussi le double onglet et l'envoi en
   * rafale (« Modifier ma commande », sur le site, annule d'abord la
   * précédente). Cette limite se lit avant la transaction : deux requêtes
   * parties ensemble peuvent encore passer toutes les deux ; la relance les
   * regroupe alors, et l'agent annule le doublon.
   *
   * Rend le parcours de la commande. Tout autre canal (aucun aujourd'hui) :
   * ni contrôle ni parcours, le comportement d'avant.
   */
  private async controlerCommandeClient(
    canal: OrderChannel,
    customer_id: string,
    payment_method: PaymentMethod | undefined,
    type: OrderType,
  ): Promise<ParcoursCommande> {
    if (canal !== OrderChannel.APP && canal !== OrderChannel.WEB) return { directe: false, aConfirmer: false };

    if (
      canal === OrderChannel.WEB &&
      payment_method !== PaymentMethod.ONLINE &&
      payment_method !== PaymentMethod.OFFLINE
    ) {
      throw new BadRequestException(REFUS_PAIEMENT_SITE.moyenAbsent);
    }

    const coupure = type === OrderType.DELIVERY ? await this.deliveryFeeHelper.isAppDeliveryDisabled() : null;
    // Types, paiement et parcours sont ceux du canal de la commande :
    // l'application et le site ont chacun leur paramétrage.
    const { types, reception } = await this.orderHelperV2.reglagesCommande(
      coupure,
      canal === OrderChannel.WEB ? 'WEB' : 'APP',
    );

    // Le site garde son message d'avant quand la livraison ne se paie qu'en ligne.
    if (
      canal === OrderChannel.WEB &&
      type === OrderType.DELIVERY &&
      payment_method === PaymentMethod.OFFLINE &&
      types.DELIVERY.actif &&
      types.DELIVERY.paiement === 'EN_LIGNE'
    ) {
      throw new BadRequestException(REFUS_PAIEMENT_SITE.indisponible);
    }
    const refus = refusCommande(types, type, payment_method, canal);
    if (refus) throw new BadRequestException(refus);

    const parcours = parcoursCommande(payment_method, reception);
    if (parcours.aConfirmer) {
      const enAttente = await this.prisma.order.findFirst({
        where: { customer_id, ...A_CONFIRMER_WHERE },
        orderBy: { created_at: 'desc' },
        select: { reference: true },
      });
      if (enAttente) {
        throw new ConflictException(
          canal === OrderChannel.WEB
            ? REFUS_PAIEMENT_SITE.dejaEnAttente(enAttente.reference)
            : REFUS_PAIEMENT_SITE.dejaEnAttenteAppli(enAttente.reference),
        );
      }
    }
    return parcours;
  }

  /**
   * PLATS RÉSERVÉS (`Dish.audiences`) à la création d'une commande.
   *
   * Client (create-v2, appli et site ; ancienne route POST /orders) : refus
   * en 400, avec un message qui nomme chaque plat et son public. Jamais 401 :
   * le site efface la session du client sur un 401.
   *
   * Personnel : la commande passe, le cas est journalisé. La grille de prise
   * de commande n'est pas filtrée tant qu'aucun client n'est choisi, et un
   * nouveau client n'est enregistré qu'à l'envoi, sans statut étudiant.
   * Bloquer ici arrêterait le comptoir sans moyen de passer outre.
   */
  private controlerPlatsReserves(
    items: readonly { dish_id: string }[],
    plats: readonly PlatAudience[],
    client: Parameters<typeof platsHorsAudience>[2] & { customer_id: string },
    options: { personnel: boolean; lignesCadeau?: ReadonlySet<number> },
  ): void {
    const refuses = platsHorsAudience(items, plats, client, options.lignesCadeau);
    if (refuses.length === 0) return;
    if (options.personnel) {
      const detail = refuses.map((plat) => `« ${plat.name} » (réservé ${libelleReservation(plat.audiences)})`);
      this.logger.warn(`Commande du personnel avec un plat réservé, client ${client.customer_id} : ${detail.join(', ')}`);
      return;
    }
    throw new BadRequestException(messagePlatsReserves(refuses));
  }

  /**
   * Valide les lignes-cadeau d'une commande app. Deux formes :
   *  - PLAT offert : un item porte `reward_id` → sa ligne est facturée 0 fr.
   *  - SUPPLÉMENT offert : un supplément d'une ligne porte `reward_id` → ce
   *    supplément est facturé 0 fr (rattaché au plat de sa ligne).
   * Chaque reward doit être un GIFT du client, GRATTÉ, non expiré, non consommé, et
   * dont l'article (payload) correspond (plat↔dish_id / supplément↔supplement_id).
   * Renvoie de quoi (a) pricer à 0 et (b) consommer atomiquement dans la txn.
   * Ici on ne fait QUE valider (aucune écriture).
   */
  private async validateGiftLines(
    items: OrderItemDto[],
    customer_id: string,
  ): Promise<{
    dishLineIndexes: Set<number>;
    suppByLine: Map<number, Set<string>>;
    rewardIds: string[];
  }> {
    const dishGifts: { index: number; reward_id: string }[] = [];
    const suppGifts: { index: number; supplementId: string; reward_id: string }[] = [];
    const seen = new Set<string>();
    const claim = (rid: string) => {
      if (seen.has(rid)) {
        throw new BadRequestException('Un même cadeau ne peut pas être utilisé deux fois.');
      }
      seen.add(rid);
    };

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      if (item.reward_id) {
        claim(item.reward_id);
        dishGifts.push({ index: i, reward_id: item.reward_id });
      }
      for (const s of item.supplements ?? []) {
        if (s.reward_id) {
          claim(s.reward_id);
          suppGifts.push({ index: i, supplementId: s.id, reward_id: s.reward_id });
        }
      }
    }

    const dishLineIndexes = new Set(dishGifts.map((g) => g.index));
    const suppByLine = new Map<number, Set<string>>();
    for (const g of suppGifts) {
      if (!suppByLine.has(g.index)) suppByLine.set(g.index, new Set());
      suppByLine.get(g.index)!.add(g.supplementId);
    }

    if (seen.size === 0) return { dishLineIndexes, suppByLine, rewardIds: [] };

    // Règle métier : pas de commande 100 % cadeau (au moins un plat payant). Un
    // supplément offert s'attache à un plat → il ne peut pas exister sans plat.
    if (dishLineIndexes.size === items.length) {
      throw new BadRequestException(
        'Un cadeau ne peut pas être commandé seul — ajoutez au moins un article à votre panier.',
      );
    }

    const rewards = await this.prisma.reward.findMany({
      where: { id: { in: [...seen] }, customer_id, type: RewardType.GIFT },
      select: { id: true, status: true, expires_at: true, payload: true },
    });
    const byId = new Map(rewards.map((r) => [r.id, r]));
    const now = Date.now();
    const ensureValid = (reward: (typeof rewards)[number] | undefined) => {
      if (!reward) throw new BadRequestException('Cadeau introuvable.');
      if (reward.status === RewardStatus.CONSUMED) {
        throw new BadRequestException('Ce cadeau a déjà été utilisé.');
      }
      if (reward.status !== RewardStatus.SCRATCHED) {
        throw new BadRequestException("Ce cadeau doit d'abord être gratté.");
      }
      if (reward.expires_at && reward.expires_at.getTime() < now) {
        throw new BadRequestException('Ce cadeau a expiré.');
      }
    };

    for (const g of dishGifts) {
      const reward = byId.get(g.reward_id);
      ensureValid(reward);
      const p = (reward!.payload as Record<string, any> | null) ?? {};
      if ((p.item_type && p.item_type !== 'DISH') || !p.dish_id || p.dish_id !== items[g.index].dish_id) {
        throw new BadRequestException('Le plat ne correspond pas au cadeau offert.');
      }
    }
    for (const g of suppGifts) {
      const reward = byId.get(g.reward_id);
      ensureValid(reward);
      const p = (reward!.payload as Record<string, any> | null) ?? {};
      if (p.item_type !== 'SUPPLEMENT' || !p.supplement_id || p.supplement_id !== g.supplementId) {
        throw new BadRequestException('Le supplément ne correspond pas au cadeau offert.');
      }
    }

    return { dishLineIndexes, suppByLine, rewardIds: [...seen] };
  }

  /**
   * Crée une nouvelle commande
   */
  async create(req: Request, createOrderDto: CreateOrderDto): Promise<any> {
    const {
      items,
      paiement_id,
      customer_id,
      address,
      restaurant_id,
      promotion_id,
      delivery_fee,
      points,
      user_id,
      delivery_service: overrideDeliveryService,
      // Sorti de l'étalement : un code n'est écrit sur la commande QUE s'il a
      // été vérifié et a donné une remise (coupon CRM grillé sinon).
      code_promo,
      ...orderData
    } = createOrderDto;

    // Code promo ou bon : chemin du PERSONNEL seulement (route /create, auteur
    // pris du jeton). La route client historique ne le transmet plus.
    const codeCoupon = user_id ? normaliserCode(code_promo) : '';

    // RG-02 non-cumul (chemin staff/call-center, comme createv2) : une commande
    // utilise SOIT les points, SOIT un seul coupon — jamais les deux.
    const wantsPoints = (points ?? 0) > 0;
    if (wantsPoints && codeCoupon) {
      throw new BadRequestException(
        'Non-cumul : utilisez soit vos points, soit un coupon, pas les deux',
      );
    }
    // Promotion automatique et coupon s'additionnaient sans plafond.
    if (promotion_id && codeCoupon) {
      throw new BadRequestException(
        'Une promotion et un code promo ou un bon ne se cumulent pas sur une même commande.',
      );
    }

    const customerId = user_id ? undefined : (req.user as Customer).id;
    // Identifier le client ou créer à partir des données
    const customerData = await this.orderHelper.resolveCustomerData({
      ...createOrderDto,
      customer_id: customer_id ?? customerId,
    });

    // Récupérer les plats et vérifier leur disponibilité
    const dishesWithDetails = await this.orderHelper.getDishesWithDetails(
      items.map((item) => item.dish_id),
    );

    // Plats réservés à une audience : la route client historique les refuse,
    // le personnel passe (le cas est seulement tracé). Les plats offerts par
    // une promotion ne sont pas dans `items` et ne sont donc pas contrôlés.
    this.controlerPlatsReserves(items, dishesWithDetails, customerData, {
      personnel: !!user_id,
    });

    // Calculer les montants et préparer les order items.
    // orderType : fait respecter available_order_types (plats + suppléments) côté serveur.
    const { orderItems, netAmount, totalDishes, totalDishesEtOptions } =
      await this.orderHelper.calculateOrderDetails(items, dishesWithDetails, {
        orderType: orderData.type,
      });
    void totalDishes;

    // Assiette des remises, construite UNE SEULE FOIS : options comprises,
    // suppléments à la carte exclus. Elle sert au calcul de la promotion, puis
    // au rejeu qui enregistre l'usage de la promotion. Deux assiettes
    // différentes pour la même commande donnaient une remise accordée et une
    // remise enregistrée qui ne coïncidaient pas, donc un plafond de campagne
    // consommé trop lentement et un coût sous-estimé au backoffice.
    // Même fonction que l'aperçu du coupon (OrderCouponService.apercu).
    const assiettePromotion = assietteDesRemises(orderItems);

    //Calculer la promotion et la création de l'utilisation de la promotion
    const promotion = await this.orderHelper.calculatePromotionPrice(
      promotion_id ?? '',
      {
        customer_id: customerData.customer_id,
        loyalty_level: customerData.loyalty_level,
      },
      totalDishesEtOptions,
      assiettePromotion,
    );

    const discountPromotion = promotion ? promotion.discount_amount : 0;
    const offersDishes = promotion ? promotion.offers_dishes : [];
    const applicable = promotion ? promotion.applicable : false;

    // MENUS COMPOSABLES : les plats offerts par une promotion « deux achetés,
    // un offert » sont écrits directement en lignes à zéro, sans passer par le
    // contrôle des plats du panier. Un plat composable arriverait donc en
    // cuisine sans sauce ni format. On le refuse ici aussi.
    if (offersDishes.length > 0) {
      const platsOfferts = await this.prisma.dish.findMany({
        where: { id: { in: offersDishes.map((o) => o.dish_id) } },
        select: { name: true, composable: true },
      });
      assertDishesNotComposable(platsOfferts);
    }

    // Calculer les frais de livraison selon la distance
    let delivery: {
      montant: number;
      zone: string;
      distance: number;
      service: DeliveryService;
      zone_id: string | null;
      original_montant?: number; // frais avant offre
      discount?: number; // remise offre sur le frais
    } | null = null;
    // Récupérer le restaurant le plus proche
    let restaurant: {
      name: string;
      id: string;
      longitude: number | null;
      latitude: number | null;
      schedule: Prisma.JsonValue;
      apikey: string | null;
    } | null = null;
    if (orderData.type == OrderType.DELIVERY) {
      restaurant = await this.orderHelper.getClosestRestaurant({
        restaurant_id: user_id ? restaurant_id : undefined,
        address,
      });
      // Vérifier l'adresse
      const addressData = await this.orderHelper.validateAddress(address ?? '');
      delivery = await this.deliveryFeeHelper.calculeFraisLivraison({
        lat: addressData.latitude,
        long: addressData.longitude,
        restaurant,
        // Les offres suivent le canal de la commande, celui écrit plus bas :
        // personnel → centre d'appels ; ancienne route client → application.
        channel: canalDesOffres({ channel: canalDeSaisie(user_id, req.user as User | undefined) }),
        orderAmount: netAmount,
        customerId: customerData.customer_id,
        dishIds: items.map((item) => item.dish_id),
      });
    } else {
      restaurant = await this.orderHelper.getClosestRestaurant({
        restaurant_id: restaurant_id,
        address,
      });
    }

    // Modèle exclusion : tous les plats du panier doivent être vendus dans ce restaurant
    if (restaurant) {
      await this.orderHelper.assertDishesSoldInRestaurant(
        restaurant.id,
        items.map((item) => item.dish_id),
      );
    }

    // Code promo ou bon : vérifié ICI, sur le panier recalculé et le restaurant
    // retenu, avec la même fonction que l'aperçu. Un refus arrête tout, rien
    // n'est écrit. La consommation se fait dans la transaction, plus bas.
    //
    // MENUS ÉTUDIANTS (24/12) : le coupon et les points portent sur le panier
    // sans eux. La promotion, elle, garde l'assiette entière.
    const remisable = partRemisable({
      netAmount,
      lignes: orderItems.map((oi) => ({ dish_id: oi.dish_id, total: oi.lineTotal })),
      assiette: assiettePromotion,
      menusEtudiants: idsMenusEtudiants(dishesWithDetails),
    });
    const coupon: CouponResolu | null = codeCoupon
      ? await this.orderCoupon.resoudre({
          code: codeCoupon,
          customerId: customerData.customer_id,
          netAmount: remisable.montant,
          assiette: remisable.assiette,
          restaurantId: restaurant?.id ?? null,
          menusEtudiants: remisable.menusEtudiants,
        })
      : null;

    // Montant frais de livraison. Le staff (call center) peut FORCER un frais — 0 INCLUS
    // (ex. livraison offerte imposée à la main). On distingue "fourni" (même 0) de "absent"
    // via `!= null` : `delivery_fee || …` écrasait à tort un 0 explicite par le frais recalculé.
    const hasFeeOverride = delivery_fee != null;
    const deliveryFee = hasFeeOverride ? Number(delivery_fee) : (delivery ? delivery?.montant : 0);
    // Frais PLEIN (avant offre) + remise, côté serveur → bilan fiable (call center inclus).
    // ⚠️ CORRIGÉ (04/08) : l'override posait base = facturé et remise = 0 — une
    // livraison offerte à la main disparaissait du bilan (lignes à 0 F dans
    // l'export, « point des réductions » faux). Désormais la BASE reste le tarif
    // plein CALCULÉ quel que soit l'override ; l'override ne force que le
    // FACTURÉ, et la remise absorbe l'écart. Invariant base = facturé + remise
    // toujours vérifié.
    const computedBase = delivery ? (delivery.original_montant ?? delivery.montant) : null;
    const deliveryFeeBase = computedBase ?? Number(deliveryFee);
    const deliveryDiscount = Math.max(0, deliveryFeeBase - Number(deliveryFee));

    // Vérifier le paiement
    const payment = await this.orderHelper.checkPayment(createOrderDto);

    // Remise des points de fidélité, et points qu'elle coûte réellement. La
    // promotion passe avant : les points ne couvrent que ce qu'elle laisse.
    const fidelite = await this.orderHelper.remiseFidelite({
      customer_id: customerData.customer_id,
      total_points: customerData.total_points,
      points,
      netAmount: remisable.montant, // plafond anti-abus (% du panier hors menus étudiants)
      autresRemises: discountPromotion + (coupon?.remise ?? 0),
    });
    const loyaltyFee = fidelite.remise;

    // Calcul de la remise. Le coupon est un MONTANT (l'ancienne formule le
    // multipliait par le panier). Plafond : les articles, jamais la livraison
    // ni la taxe ; le total ne descend donc jamais sous les frais.
    const discount = Math.min(
      netAmount,
      (coupon?.remise ?? 0) + loyaltyFee + discountPromotion,
    );

    // Calcul du montant remisé
    const totalAfterDiscount = netAmount - discount;

    // calcul de la taxe
    const tax = user_id
      ? 0
      : await this.orderHelper.calculateTax(totalAfterDiscount);

    // Calcul du montant TTC
    const totalAmount = totalAfterDiscount + tax + deliveryFee;

    if (payment && payment.amount < totalAmount) {
      throw new BadRequestException(
        'Le montant du paiement est inférieur au montant de la commande',
      );
    }
    /*
      ⚠️ Était appelé SANS await : la vérification (restaurant ouvert, plats
      proposés) partait dans le vide, son rejet n'était jamais rattrapé, et
      selon le réglage de Node un rejet non géré fait tomber le processus.
    */
    await this.orderHelperV2.validateRestaurantChoice(restaurant.id, items.map((item) => item.dish_id));
    // Générer un numéro de commande unique
    const orderNumber = await this.referenceLibre(() => this.generateDataService.generateOrderReference());
    // Un seul instant pour la date et l'heure par défaut : lus séparément,
    // ils pouvaient tomber de part et d'autre de minuit.
    const creeLe = new Date();

    // Transaction pour garantir l'intégrité des données
    const { createdOrder: order, consommation } = await this.prisma.$transaction(async (prisma) => {
      // Créer la commande
      const createdOrder = await prisma.order.create({
        data: {
          ...orderData,
          // Code normalisé, seulement s'il a donné une remise.
          ...(coupon && { code_promo: coupon.code }),
          fullname: customerData.fullname,
          phone: customerData.phone,
          email: customerData.email,
          // Points effectivement consommés par la remise, pas ceux demandés.
          ...(loyaltyFee > 0 && { points: fidelite.points }),
          ...(applicable && { promotion: { connect: { id: promotion_id } } }),
          customer: {
            connect: {
              id: customerData.customer_id,
            },
          },
          ...(user_id && {
            user: {
              connect: {
                id: user_id,
              },
            },
          }),
          // Ancienne route client → APP ; personnel → comptoir (compte de
          // restaurant) ou centre d'appels. Auteur pris du jeton.
          channel: canalDeSaisie(user_id, req.user as User | undefined),
          restaurant: {
            connect: {
              id: restaurant.id,
            },
          },
          reference: orderNumber,
          recovery_code: this.generateDataService.generateRecoveryCode(),
          ...(payment && { paiements: { connect: { id: payment.id } } }),
          address: address ?? '',
          // `deliveryFee` intègre déjà l'override staff (0 inclus) ou le frais recalculé.
          delivery_fee: Number(deliveryFee),
          delivery_fee_base: Number(deliveryFeeBase),
          delivery_discount: Number(deliveryDiscount),
          // Distance ayant servi à facturer, pour pouvoir vérifier après coup.
          // Ce chemin reçoit un objet au type plus étroit, d'où la lecture
          // prudente : la distance exacte n'y est pas toujours déclarée.
          delivery_distance_km:
            (delivery as { distance_exacte?: number } | undefined)?.distance_exacte ??
            delivery?.distance ??
            null,
          // Override admin > auto-détection zone > fallback TURBO
          delivery_service: overrideDeliveryService ?? (delivery ? delivery.service : DeliveryService.TURBO),
          zone_id: delivery ? delivery.zone_id : undefined,
          tax: Number(tax),
          discount: Number(discount),
          net_amount: Number(netAmount),
          amount: Number(totalAmount),
          date: orderData.date ? new Date(orderData.date || '') : creeLe,
          // Sans heure saisie : l'heure de création à Abidjan, plus « 10:00 ».
          time: heureDeLaCommande(orderData.time, creeLe),
          payment_method: user_id ? PaymentMethod.OFFLINE : PaymentMethod.ONLINE,
          status: user_id ? OrderStatus.ACCEPTED : OrderStatus.PENDING,
          paied_at: payment ? payment.created_at : null,
          paied: payment ? true : false,
          order_items: {
            create: [
              ...orderItems.map((item) => ({
                dish_id: item.dish_id,
                quantity: item.quantity,
                amount: item.amount,
                unit_price: item.dishPrice,
                options_price: item.supplementsPrice,
                line_total: item.lineTotal,
                epice: item.epice,
                supplements: item.supplements,
                options: item.options ?? [],
              })),
              // Plats offerts par une promotion : figés à 0 explicitement, pour
              // qu'aucun calcul ultérieur ne les revalorise au prix catalogue.
              ...offersDishes.map((item) => ({
                dish_id: item.dish_id,
                quantity: item.quantity,
                amount: 0,
                unit_price: 0,
                options_price: 0,
                line_total: 0,
                supplements: [],
              })),
            ],
          },
          entity_status: EntityStatus.ACTIVE,
        },
        include: {
          order_items: {
            include: {
              dish: true,
            },
          },
          customer: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              phone: true,
              email: true,
              image: true,
            },
          },
          // Liste blanche, jamais la clé Turbo ni le jeton HubRise.
          restaurant: { select: RESTAURANT_COMMANDE_SELECT },
          paiements: true,
        },
      });

      // Coupon consommé DANS la transaction : s'il ne peut plus l'être (bon
      // débité entre-temps, code épuisé), la commande n'est pas créée.
      const consommation: ConsommationCoupon | null = coupon
        ? await this.orderCoupon.consommer(prisma, {
            coupon,
            orderId: createdOrder.id,
            customerId: customerData.customer_id,
            restaurantId: restaurant?.id ?? null,
          })
        : null;

      return { createdOrder, consommation };
    });

    // Journal d'audit avec l'agent, notification au client pour un bon.
    if (consommation) {
      this.orderCoupon.signalerUsage({
        order,
        consommation,
        acteur: req.user as User,
      });
    }

    if (user_id) {
      // Envoyer l'événement de création de commande
      this.orderEvent.orderCreatedEvent({
        order,
        payment_id: payment?.id,
        loyalty_level: customerData.loyalty_level,
        // MÊME assiette que le calcul de la remise, sinon l'usage enregistré ne
        // correspond pas à la remise réellement accordée : le plafond de la
        // campagne se consomme trop lentement et son coût est sous-estimé.
        totalDishes: totalDishesEtOptions,
        orderItems: assiettePromotion,
      });

      // Émettre l'événement de création de commande
      this.orderWebSocketService.emitOrderCreated(order);

      // Contrôles de livraison : tarif, acheminement, distance. Fire-and-forget,
      // ils ne peuvent pas faire échouer la commande qu'ils examinent.
      void this.signalerAnomalieLivraison(order);

      // WhatsApp de confirmation : uniquement si le client n'a PAS l'app, et
      // uniquement pour les commandes qui NE SONT PAS à livrer.
      //
      // Une commande à livrer reçoit à la place le message de DÉPART du
      // livreur, qui porte le code de récupération. L'envoyer aussi à la
      // création ferait deux messages pour la même commande, dont le premier
      // sans le code, donc sans l'information la plus utile.
      if (order.type !== OrderType.DELIVERY) {
        this.sendTrackingWhatsAppIfNoApp(
          customerData.customer_id,
          customerData.fullname || order.phone || 'Client',
          order.phone || '',
          order.reference || '',
        ).catch((err) =>
          this.logger.error(`Erreur envoi WhatsApp tracking: ${err.message}`),
        );
      }
    }

    // Commande backoffice créée directement ACCEPTED → comptabiliser l'usage
    // du code promo (elle ne passe pas par une transition de statut ultérieure).
    if (order.status === OrderStatus.ACCEPTED) {
      try {
        await this.promoCodeService.activateUsageForOrder(order);
      } catch (e) {
        this.logger.error(`Sync usage promo (create ACCEPTED) échoué pour ${order.id}: ${e?.message}`);
      }
    }

    return order;
  }

  /**
   * Envoie un WhatsApp de suivi si le client n'a pas l'app installée.
   * Détecte l'absence d'app via expo_push_token et onesignal_id.
   */
  private async sendTrackingWhatsAppIfNoApp(
    customerId: string,
    customerName: string,
    phone: string,
    orderReference: string,
  ) {
    const notifSettings = await this.prisma.notificationSetting.findUnique({
      where: { customer_id: customerId },
      select: { expo_push_token: true, onesignal_id: true },
    });

    // Si le client a un push token → il a l'app → on ne fait rien
    if (notifSettings?.expo_push_token || notifSettings?.onesignal_id) {
      this.logger.log(`Client ${customerId} a l'app, pas de WhatsApp tracking`);
      return;
    }

    // Pas d'app → envoyer le WhatsApp tracking
    this.logger.log(`Client ${customerId} n'a pas l'app, envoi WhatsApp tracking pour commande ${orderReference}`);
    await this.twilioService.sendTrackingOrder({
      phoneNumber: phone,
      customerName: customerName || 'Client',
      orderReference,
    });
  }

  /**
   * Met à jour le statut d'une commande
   */
  /**
   * @param options.parLeClient  Posé par la seule route du CLIENT
   *   (`PATCH /orders/:id/client/status`). Jamais lu dans `meta`, que la route
   *   du personnel recopie depuis le corps de la requête.
   * @param options.conditionEcriture  État que la commande doit encore avoir
   *   AU MOMENT DE L'ÉCRITURE, ajouté au `where` de l'écriture ordinaire.
   *   Sinon 409 « vient de changer ». Posé par l'annulation d'une commande à
   *   confirmer depuis « À relancer » (`A_CONFIRMER_WHERE`, 19/10) : un
   *   collègue qui la reprend au téléphone pendant ce temps l'emporte, au lieu
   *   de voir annulée une commande qu'il vient de transmettre au restaurant.
   */
  /**
   * « TERMINER LA COMMANDE » par l'administrateur (demande du 06/11), quelle que
   * soit l'étape depuis son acceptation.
   *
   * Payée, elle est terminée. Pas encore payée, elle passe « Récupérée » et
   * reste à encaisser : jamais une commande terminée sans paiement, elle se
   * termine d'elle-même à l'encaissement. Sa livraison et sa course se ferment
   * comme pour tout changement de statut vers « Récupérée » ou « Terminée »
   * (`CommandeFinieCourseListener`, course Turbo : `CommandeFinieListener`).
   */
  async terminerParAdmin(id: string, user: { id: string; role: UserRole }) {
    const order = await this.findById(id);
    const { COMPLETED, COLLECTED, PENDING } = OrderStatus;
    if (order.status === COMPLETED) throw new ConflictException('Cette commande est déjà terminée.');
    if (order.status === PENDING) {
      throw new ConflictException("Cette commande n'a pas encore été acceptée.");
    }
    if (order.status === COLLECTED && !order.paied) {
      throw new ConflictException("Cette commande reste à encaisser : elle se terminera à l'encaissement.");
    }
    return this.updateStatus(
      id,
      order.paied ? COMPLETED : COLLECTED,
      { userId: user.id, role: user.role },
      { sauterEtapes: true },
    );
  }

  async updateStatus(
    id: string,
    status: OrderStatus,
    meta?: Record<string, any>,
    options: {
      parLeClient?: boolean;
      conditionEcriture?: Prisma.OrderWhereInput;
      sauterEtapes?: boolean;
      /**
       * La commande était un brouillon avant un geste qui l'a déjà modifiée
       * (paiement ajouté à la main, 14/11) : relue payée, elle ne l'est plus,
       * et le restaurant ne recevrait pas « Nouvelle commande ».
       */
      etaitBrouillon?: boolean;
    } = {},
  ) {
    const order = await this.findById(id);
    //Meta peut contenir estimated_delivery_time, estimated_preparation_time, deliveryDriverId, role
    // Valider la transition d'état.
    // Exception métier : un ADMIN peut ANNULER une commande QUEL QUE SOIT son état.
    // Les autres rôles (et les clients) restent soumis aux règles de l'app
    // (annulation uniquement depuis PENDING/ACCEPTED).
    const isAdmin = meta?.role === UserRole.ADMIN;
    this.orderHelper.validateStatusTransition(order.type, order.status, status, {
      allowCancelFromAnyStatus: isAdmin,
      sauterEtapes: options.sauterEtapes,
    });
    // Déjà remise au livreur (code de retrait, autre caisse) : rien à refaire,
    // ni second événement, ni seconde annonce au livreur (relecture du 23/10).
    if (status === OrderStatus.PICKED_UP && order.status === OrderStatus.PICKED_UP) {
      throw new ConflictException('Cette commande est déjà remise au livreur.');
    }

    /**
     * On ne lance pas la préparation des heures avant l'heure convenue.
     *
     * L'administrateur passe outre : il arrive qu'on doive prendre de l'avance
     * pour une raison que le logiciel ne connaît pas, un gros service à venir
     * ou une cuisine qui ferme plus tôt. La règle protège de l'étourderie, elle
     * ne doit pas empêcher une décision assumée.
     */
    this.orderHelper.assertPreparationAutorisee(order, status, {
      ignorerAvance: isAdmin,
    });

    // Actions spécifiques selon le changement d'état
    await this.orderHelper.handleStatusSpecificActions(order, status, meta);

    /**
     * PANIER EN LIGNE ABANDONNÉ : plus de disparition silencieuse.
     *
     * Une commande en ligne restée EN ATTENTE puis annulée était marquée
     * `DELETED`, donc retirée de tous les écrans du personnel. Personne ne
     * voyait plus qu'un client avait renoncé, ni à quelle fréquence : le
     * renoncement au paiement est pourtant le signal le plus utile qu'on
     * puisse lire sur cet écran. Elle reste désormais ACTIVE, au statut
     * CANCELLED, visible comme n'importe quelle autre annulation.
     *
     * Effet de bord corrigé au passage : le client recevait DEUX
     * notifications, « Commande annulée » puis « Commande supprimée », la
     * seconde déclenchée par ce même `DELETED`. Seule la première part
     * maintenant, et c'est la seule qui décrive ce qui s'est produit.
     *
     * La suppression explicite d'une commande par le personnel
     * (`remove()`) n'est pas concernée : elle reste un geste délibéré.
     *
     * ⚠️ REVU LE 01/10, à la demande de l'utilisateur : le PANIER NON PAYÉ que
     * le CLIENT annule lui-même repasse DELETED (CANCELLED, `deleted_at`), et
     * `cancelled_by` vaut `ANNULEE_PAR_CLIENT`. Il sort de Commandes, En
     * cours, statistiques et CRM, mais reste visible du centre d'appels dans
     * « À relancer », avec le motif « Annulée par le client » : le signal
     * qu'on voulait garder est là, et la reprise au téléphone le réactive.
     * Strictement : route du client, brouillon (application, en ligne, non
     * payé, en attente). Toute annulation par le personnel reste ACTIVE.
     * Toujours UNE notification au client : l'écouteur n'envoie pas « Commande
     * supprimée » pour une commande annulée.
     *
     * ⚠️ REVU LE 25/11, à la demande de l'utilisateur : le panier annulé par
     * le client N'EST PLUS SUPPRIMÉ. Il reste ACTIVE, se voit dans Commandes
     * (Annulée), et garde `cancelled_by` = `ANNULEE_PAR_CLIENT`. Il ne compte
     * toujours pas comme une commande (CRM, statistiques, « a commandé ») et
     * reste dans « À relancer » (`PANIER_ANNULE_PAR_CLIENT_WHERE`, qui ne lit
     * plus `entity_status`).
     */
    const annulationDuPanierParLeClient =
      options.parLeClient === true && status === OrderStatus.CANCELLED && estBrouillon(order);
    const maintenant = new Date();
    const donnees = {
      estimated_delivery_time: this.orderHelper.calculateEstimatedTime(
        meta?.estimated_delivery_time ?? '',
      ),
      estimated_preparation_time: this.orderHelper.calculateEstimatedTime(
        meta?.estimated_preparation_time ?? '',
      ),
      updated_at: new Date(),
      status,
      ...(status === OrderStatus.ACCEPTED && { accepted_at: new Date() }),
      ...(status === OrderStatus.IN_PROGRESS && { prepared_at: new Date() }),
      ...(status === OrderStatus.READY && { ready_at: new Date() }),
      ...(status === OrderStatus.PICKED_UP && { picked_up_at: new Date() }),
      ...(status === OrderStatus.COLLECTED && { collected_at: new Date() }),
      ...(status === OrderStatus.COMPLETED && { completed_at: new Date() }),
      ...(status === OrderStatus.CANCELLED && { cancelled_at: maintenant, cancelled_by: meta?.userId, cancelled_reason: meta?.reason || '' }),
      // Audit : dernier modificateur staff (meta.role n'est présent que sur le
      // flux backoffice ; côté client `/client/status` il est absent → on n'écrase pas).
      ...(meta?.role && meta?.userId ? { updated_by: meta.userId } : {}),
    };
    const includeStatut = {
      order_items: {
        include: {
          dish: true,
        },
      },
      paiements: true,
      // ⚠️ `notification_settings` y figurait : le jeton Expo et les
      // identifiants OneSignal du client partaient dans la réponse et, par
      // socket, vers tout le restaurant et tout le back office. Le jeton est
      // relu à part, plus bas, pour la seule notification interne.
      customer: { select: CLIENT_COMMANDE_SELECT },
      // Liste blanche : nom, adresse, téléphone et courriel suffisent au
      // ticket imprimé du backoffice ; la réponse part aussi au client.
      restaurant: { select: RESTAURANT_COMMANDE_SELECT },
    } satisfies Prisma.OrderInclude;

    /**
     * Écriture CONDITIONNÉE de l'annulation par le client (revue du 01/10).
     *
     * La commande a été lue au début, puis le remboursement (s'il y a lieu)
     * a pu prendre plusieurs secondes. Entre-temps, un paiement a pu arriver
     * ou le centre d'appels la reprendre au téléphone. Le marqueur du panier
     * annulé par le client (`cancelled_by` = `ANNULEE_PAR_CLIENT`, commande
     * restée active depuis le 25/11) n'est donc posé que si, AU MOMENT DE
     * L'ÉCRITURE, c'est encore un brouillon
     * (application, en ligne, non payé, en attente) et qu'aucun paiement
     * réussi n'y reste rattaché : un remboursement en échec laisse le
     * paiement réussi (le client reçoit un bon à la place), et une commande
     * dont l'argent a été reçu ne doit jamais disparaître des écrans. Même
     * critère que la migration 20261001180000.
     *
     * Sinon, c'est l'annulation ordinaire (commande active, auteur = le
     * client), elle aussi conditionnée au statut lu : si la commande a
     * changé de statut entre-temps, 409, le client relit et recommence.
     */
    /**
     * REMISE AU LIVREUR (bouton « Livreur a récupéré ») écrite seulement si la
     * commande est encore dans l'état lu (relecture du 23/10) : la caisse qui
     * saisit le code de retrait au même instant l'emporte, ce bouton reçoit
     * 409 et rien n'est annoncé deux fois (ni journal, ni « Tout est récupéré »).
     */
    const conditionRemise: Prisma.OrderWhereInput | undefined =
      status === OrderStatus.PICKED_UP && options.parLeClient !== true ? { status: order.status } : undefined;
    const conditions = [options.conditionEcriture, conditionRemise].filter((c): c is Prisma.OrderWhereInput => !!c);

    let updatedOrder: Prisma.OrderGetPayload<{ include: typeof includeStatut }> | null = null;
    if (annulationDuPanierParLeClient) {
      const { count } = await this.prisma.order.updateMany({
        where: {
          id: order.id,
          ...BROUILLON_WHERE,
          paiements: { none: { status: PaiementStatus.SUCCESS } },
        },
        data: {
          ...donnees,
          cancelled_by: ANNULEE_PAR_CLIENT,
          // Reste ACTIVE depuis le 25/11 (demande du client) : visible dans
          // Commandes, Annulée. Avant, elle était supprimée.
        },
      });
      if (count === 1) {
        updatedOrder = await this.prisma.order.findUniqueOrThrow({
          where: { id: order.id },
          include: includeStatut,
        });
      }
    }
    if (!updatedOrder) {
      try {
        updatedOrder = await this.prisma.order.update({
          where: {
            id: order.id,
            ...(options.parLeClient === true && { status: order.status }),
            ...(conditions.length > 0 && { AND: conditions }),
          },
          data: donnees,
          include: includeStatut,
        });
      } catch (e) {
        if (e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
          if (options.parLeClient === true) {
            throw new ConflictException(
              'Cette commande vient de changer : actualisez-la avant de l\'annuler.',
            );
          }
          if (conditions.length > 0) {
            throw new ConflictException('Cette commande vient de changer\u00a0: actualisez la liste.');
          }
        }
        throw e;
      }
    }

    /**
     * RÉCUPÉRÉE ET DÉJÀ PAYÉE : elle se termine (03/11).
     *
     * La caisse encaisse souvent AVANT la remise (au comptoir, ou quand le
     * livreur rapporte l'argent). L'encaissement ne termine que ce qui est
     * déjà récupéré, et la remise ne regardait pas le paiement : la commande
     * restait « Récupérée » pour toujours. Même règle que l'appli du livreur
     * et Turbo : payée, elle est terminée. Revendication sur l'état écrit, si
     * bien qu'un encaissement arrivé entre la lecture et l'écriture compte.
     */
    if (updatedOrder.status === OrderStatus.COLLECTED) {
      const { count } = await this.prisma.order.updateMany({
        where: { id: order.id, status: OrderStatus.COLLECTED, paied: true },
        data: { status: OrderStatus.COMPLETED, completed_at: new Date() },
      });
      if (count === 1) {
        updatedOrder = await this.prisma.order.findUniqueOrThrow({
          where: { id: order.id },
          include: includeStatut,
        });
      }
    }

    // Destinataire de la notification « statut de commande » : lu ici, jamais
    // rangé dans la commande qui repart. Le statut est déjà enregistré : un
    // échec de cette lecture coûte la notification, pas la transition.
    const reglagesPush = await this.prisma.notificationSetting
      .findUnique({
        where: { customer_id: updatedOrder.customer_id },
        select: { expo_push_token: true },
      })
      .catch((e) => {
        this.logger.warn(`Jeton de notification illisible pour la commande ${order.id}: ${e?.message}`);
        return null;
      });

    // Cycle de vie de l'usage du code promo selon le statut :
    //  - → ACCEPTED (paiement confirmé) : comptabilise l'usage (usage_count++)
    //  - → CANCELLED : rend le coupon. Code promo décompté (usage_count--) ET,
    //    désormais, bon d'achat recrédité (prolongé de 30 jours s'il a expiré),
    //    pour toutes les commandes, application comprise (décision du 25/09).
    // Idempotent ; isolé pour ne jamais casser la maj statut.
    try {
      if (status === OrderStatus.ACCEPTED && order.status !== OrderStatus.ACCEPTED) {
        await this.promoCodeService.activateUsageForOrder(updatedOrder);
      } else if (status === OrderStatus.CANCELLED) {
        await this.orderCoupon.restituerPourCommande(
          {
            id: order.id,
            reference: order.reference,
            customer_id: order.customer_id,
            restaurant_id: order.restaurant_id,
          },
          { motif: 'ANNULATION', acteurId: meta?.userId ?? null, acteurRole: meta?.role ?? null },
        );
      }
    } catch (e) {
      this.logger.error(`Sync usage promo (statut ${status}) échoué pour ${order.id}: ${e?.message}`);
    }

    // Envoyer l'événement de mise à jour de statut de commande
    this.orderEvent.orderStatusUpdatedEvent({
      order: updatedOrder,
      // État PRÉCÉDENT : un panier non payé qu'on annule ne sonne pas au restaurant.
      etait_brouillon: options.etaitBrouillon ?? estBrouillon(order),
      expo_token: reglagesPush?.expo_push_token ?? null,
      voucher: meta?._voucher ? {
        code: meta._voucher.code,
        initial_amount: meta._voucher.initial_amount,
        expires_at: meta._voucher.expires_at,
      } : null,
    });

    // Émettre l'événement de mise à jour de statut avec l'ancien statut
    this.orderWebSocketService.emitStatusUpdate(updatedOrder, order.status);

    /*
      L'alerte « terminée sans paiement » ne part PLUS d'ici.

      Elle partait à la seconde du changement de statut, alors que le paiement
      arrive parfois bien après : un cas mesuré en production montrait
      1 h 00 min 15 s d'écart. Le groupe recevait donc des impayés qui n'en
      étaient pas. C'est désormais OrderImpayeTask qui juge, 90 minutes plus
      tard, et qui annonce la régularisation si le paiement finit par tomber.
    */

    return updatedOrder;
  }

  /**
   * Une commande qui s'achève doit être payée. Sinon, on le dit.
   *
   * Vérifié au moment où la commande atteint son terme, remise au client ou
   * clôturée : c'est le dernier instant où quelqu'un peut encore agir, le
   * client étant encore là ou joignable. Passé ce point, un manque se découvre
   * à la caisse du soir, quand il est trop tard pour rattraper quoi que ce soit.
   *
   * Effet de bord PUR : jamais d'exception, jamais d'attente. Signaler un
   * problème ne doit pas empêcher la commande de se clôturer.
   */
  /**
   * Contrôles de livraison sur une commande qui vient d'être créée.
   *
   * FIRE-AND-FORGET, comme toutes les alertes : cette méthode ne doit jamais
   * empêcher une commande de passer. Tout est enveloppé, rien ne remonte.
   *
   * ── Pourquoi APRÈS la création, et pas dans le calcul des frais ──────────
   * Les deux routes d'aperçu (`obtenirFraisLivraison`, `obtenirItineraireLivraison`)
   * appellent le helper de tarification sans créer de commande : un contrôle
   * posé là crierait sur de simples simulations, et son message n'aurait aucune
   * référence à citer. C'est le défaut que porte LIVRAISON_GRATUITE_ANORMALE.
   * Surtout, l'override du caissier est appliqué APRÈS le retour du helper : de
   * l'intérieur, il est invisible.
   *
   * ── Une seule alerte par commande ───────────────────────────────────────
   * Une course lointaine mal acheminée et mal facturée déclenche les trois
   * contrôles. On n'écrit qu'un message, celui du motif le plus grave, et les
   * autres constats deviennent des lignes de détail. Trois messages partiels
   * valent moins qu'un message complet, et le canal reste lisible.
   */
  private async signalerAnomalieLivraison(commande: {
    id: string;
    reference: string;
    type: string;
    user_id?: string | null;
    restaurant_id?: string | null;
    delivery_fee?: number | null;
    delivery_fee_base?: number | null;
    delivery_discount?: number | null;
    delivery_distance_km?: number | null;
    zone_id?: string | null;
  }): Promise<void> {
    try {
      if (commande.type !== OrderType.DELIVERY) return;

      const facture = Number(commande.delivery_fee ?? 0);
      const base = Number(commande.delivery_fee_base ?? 0);
      const remise = Number(commande.delivery_discount ?? 0);
      const distance = commande.delivery_distance_km ?? null;

      const details: string[] = [];
      let code: CodeAlerte | null = null;

      // ── 1. Tarif : l'écart est-il EXPLIQUÉ par la remise enregistrée ? ────
      //
      // On ne compare pas le facturé à la grille : avec les zones Turbo
      // actives, la grille ne fixe le prix que d'une commande sur quatre, et
      // rejouer la grille produirait des centaines de faux écarts.
      //
      // On ne se contente pas non plus d'un seuil en francs : sur neuf jours,
      // 123 écarts sur 135 sont des remises parfaitement enregistrées, donc des
      // gestes commerciaux normaux. Les alerter serait du bruit.
      //
      // La seule question qui vaille est : `facturé + remise` se recolle-t-il à
      // la base ? Quand non, de l'argent a bougé sans que rien ne l'explique.
      // C'est notamment le seul moyen de voir une SURFACTURATION, que
      // `deliveryDiscount = Math.max(0, base - facturé)` écrase à zéro.
      const tarif = ecartTarifInexplique(facture, base, remise);
      if (tarif.motif) {
        code = CodeAlerte.TARIF_LIVRAISON_INCOHERENT;
        details.push(
          tarif.motif === 'surfacture'
            ? `Surfacturé de ${tarif.montant} F : facturé ${facture} F alors que le calcul donnait ${base} F.`
            : `Manque ${tarif.montant} F : facturé ${facture} F + remise ${remise} F ne font pas les ${base} F calculés.`,
        );
      }

      // ── 1 bis. Garde-fou de grille, hors zone Turbo ───────────────────────
      //
      // Quand aucune zone Turbo n'a fixé le prix, c'est la grille qui l'a fait,
      // et la base DOIT valoir exactement le palier. Ce contrôle ne dit rien
      // aujourd'hui — zéro écart sur neuf jours — et c'est sa raison d'être :
      // il ne parlera que si la grille est mal saisie ou si une régression
      // casse le calcul.
      if (!commande.zone_id && distance != null && base > 0) {
        const reglages = await this.deliveryFeeHelper.load().catch(() => null);
        // Une grille illisible retombe silencieusement sur celle du code, qui
        // n'est pas celle appliquée : mieux vaut ne rien dire que comparer à la
        // mauvaise référence.
        if (reglages?.grid?.length) {
          const attendu = this.deliveryFeeHelper.priceForDistance(reglages.grid, distance);
          if (Math.abs(base - attendu) > TOLERANCE_FCFA) {
            code = code ?? CodeAlerte.TARIF_LIVRAISON_INCOHERENT;
            details.push(
              `Hors zone Turbo, la grille prévoit ${attendu} F pour ${distance.toFixed(1)} km, la base vaut ${base} F.`,
            );
          }
        }
      }

      // ── 2. Acheminement, uniquement sur saisie humaine ────────────────────
      //
      // Sur le chemin application, le serveur choisit lui-même le restaurant le
      // plus proche parmi les ouverts qui vendent tous les plats : il ne peut
      // pas se tromper, et contrôler son propre choix n'apprendrait rien.
      // Au centre d'appel, le restaurant saisi n'est vérifié par RIEN.
      if (commande.user_id && commande.restaurant_id) {
        const suspect = await this.acheminementSuspect(
          commande.restaurant_id,
          commande.id,
        );
        if (suspect) {
          code = code ?? CodeAlerte.ACHEMINEMENT_SUSPECT;
          details.push(suspect);
        }
      }

      // ── 3. Distance ───────────────────────────────────────────────────────
      if (courseTresLongue(distance)) {
        code = code ?? CodeAlerte.LIVRAISON_TRES_LOIN;
        details.push(`Course de ${(distance as number).toFixed(1)} km par la route.`);
      }

      if (!code) return;

      this.alertes.signaler({
        code,
        restaurantId: commande.restaurant_id ?? null,
        reference: commande.reference,
        details,
        // Une clé par COMMANDE : sans elle, deux commandes du même restaurant
        // dans la même fenêtre de cinq minutes se feraient taire l'une l'autre.
        cleBridage: `${code}:${commande.reference}`,
        meta: {
          orderId: commande.id,
          facture,
          base,
          remise,
          distance_km: distance,
          zone_turbo: Boolean(commande.zone_id),
          canal: commande.user_id ? 'centre d\'appel' : 'application',
        },
      });
    } catch (e) {
      // Un contrôle raté ne doit jamais remonter jusqu'au client.
      this.logger.warn(
        `Contrôle de livraison non effectué pour ${commande?.reference} : ${(e as Error)?.message}`,
      );
    }
  }

  /**
   * Le restaurant retenu est-il nettement plus loin que le plus proche ?
   *
   * Renvoie la ligne de détail à afficher, ou null si rien à signaler.
   *
   * ⚠️ Comparaison à VOL D'OISEAU, alors que la facturation se fait par la
   *    route. C'est assumé : chercher le plus proche par la route coûterait
   *    cinq appels Google par commande, sur le chemin de création, pour
   *    départager des candidats que le vol d'oiseau sépare déjà largement au
   *    seuil retenu. Le message le dit, pour qu'on ne le lise pas comme une
   *    certitude.
   */
  private async acheminementSuspect(
    restaurantId: string,
    orderId: string,
  ): Promise<string | null> {
    // Le point de livraison n'est pas en colonnes : il vit dans le JSON
    // `address`, aux côtés du libellé. Un JSON libre peut arriver vide ou mal
    // formé, d'où la lecture prudente — sans point, pas de contrôle, et c'est
    // préférable à un contrôle qui compare des zéros.
    const commande = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { address: true },
    });
    const point = commande?.address as { latitude?: number; longitude?: number } | null;
    if (!pointExploitable(point?.latitude, point?.longitude)) return null;
    const lat = point!.latitude as number;
    const lon = point!.longitude as number;

    const restaurants = await this.prisma.restaurant.findMany({
      where: { entity_status: EntityStatus.ACTIVE },
      select: { id: true, name: true, latitude: true, longitude: true, schedule: true },
    });

    const retenu = restaurants.find((r) => r.id === restaurantId);
    if (!retenu?.latitude || !retenu?.longitude) return null;

    const distanceDe = (r: { latitude: number | null; longitude: number | null }) =>
      r.latitude == null || r.longitude == null
        ? null
        : this.generateDataService.haversineDistance(lat, lon, r.latitude, r.longitude);

    const distanceRetenu = distanceDe(retenu);
    if (distanceRetenu == null) return null;

    // On ne compare qu'aux restaurants OUVERTS : reprocher d'avoir évité un
    // restaurant fermé serait un faux positif garanti.
    let meilleur: { nom: string; km: number } | null = null;
    for (const r of restaurants) {
      if (r.id === restaurantId) continue;
      const km = distanceDe(r);
      if (km == null) continue;
      if (!this.orderHelper.estOuvert(r.schedule)) continue;
      if (!meilleur || km < meilleur.km) meilleur = { nom: r.name, km };
    }

    if (!meilleur || !acheminementInterpelle(distanceRetenu, meilleur.km)) return null;

    return (
      `Rattachée à ${retenu.name} (${distanceRetenu.toFixed(1)} km à vol d'oiseau) ` +
      `alors que ${meilleur.nom} est à ${meilleur.km.toFixed(1)} km. ` +
      `À vérifier : le plus proche à vol d'oiseau n'est pas toujours le plus rapide.`
    );
  }


  /**
   * Récupère une commande par son ID
   */
  /**
   * @param options.inclurePanierAnnuleParClient  Rend aussi un panier annulé
   *   par le client et supprimé (annulé avant le 25/11, quand l'annulation le
   *   supprimait), encore relançable. Depuis, il reste actif. Réservé aux rôles
   *   qui voient les brouillons (`peutVoirLesBrouillons` : ADMIN, CALL_CENTER),
   *   pour ouvrir le tiroir et le formulaire depuis « À relancer ». Toute
   *   autre commande supprimée reste introuvable, pour tous.
   */
  async findById(id: string, options: { inclurePanierAnnuleParClient?: boolean } = {}) {
    if (!id) {
      throw new BadRequestException("L'identifiant de la commande est requis");
    }

    const whereCondition = parIdentifiantOuReference(id);

    const order = await this.prisma.order.findFirst({
      where: options.inclurePanierAnnuleParClient
        ? {
            AND: [
              whereCondition,
              { OR: [{ entity_status: { not: EntityStatus.DELETED } }, PANIER_ANNULE_PAR_CLIENT_WHERE] },
            ],
          }
        : {
            ...whereCondition,
            entity_status: { not: EntityStatus.DELETED },
          },
      include: {
        order_items: {
          include: {
            dish: true,
          },
        },
        paiements: true,
        customer: true,
        promotion: true,
        // Créateur de la commande (staff backoffice/caisse) — null si commande
        // passée par le client depuis l'app. Affiché côté admin uniquement.
        user: {
          select: { id: true, fullname: true, email: true, role: true },
        },
        restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        // Suivi de livraison temps réel (app cliente) : présent uniquement pour
        // les commandes livrées par un livreur interne Chicken Nation (le
        // graphe Delivery → Course → Deliverer n'existe pas pour Turbo/PICKUP).
        // L'app cliente s'en sert pour rendre la carte type Uber Eats : statut
        // de la livraison, infos livreur (nom, photo, téléphone) et sa dernière
        // position GPS connue (point de départ avant les pings WS live).
        delivery: {
          select: {
            id: true,
            statut: true,
            sequence_order: true,
            in_route_at: true,
            arrived_at: true,
            delivered_at: true,
            // Code 4 chiffres que le client dicte au livreur à la remise pour
            // confirmer la réception (Delivery → DELIVERED). Exposé au client
            // (il en est le destinataire) ; le livreur, lui, ne le voit jamais
            // (son service `order-deliverer.service` a un select distinct).
            delivery_pin: true,
            // Annulation Turbo DÉCOUPLÉE : quand Turbo annule la course, la
            // commande reste vivante — le backoffice affiche la raison ici
            // (bannière drawer/détail) et le staff décide (relancer/annuler).
            turbo_cancelled_reason: true,
            course: {
              select: {
                id: true,
                reference: true,
                statut: true,
                cancelled_by: true,
                cancelled_reason: true,
                deliverer: {
                  select: {
                    id: true,
                    first_name: true,
                    last_name: true,
                    phone: true,
                    image: true,
                    type_vehicule: true,
                    last_location: true,
                    last_location_at: true,
                    last_heading_deg: true,
                  },
                },
              },
            },
          },
        },
      },
    });

    if (!order) {
      throw new NotFoundException(`Commande est introuvable`);
    }

    // Résolution du dernier modificateur staff (champ simple `updated_by`, pas
    // de relation Prisma — cf. schéma). Attaché sous `updated_by_user`.
    let updated_by_user: {
      id: string;
      fullname: string;
      email: string;
      role: string;
    } | null = null;
    if (order.updated_by) {
      updated_by_user = await this.prisma.user.findUnique({
        where: { id: order.updated_by },
        select: { id: true, fullname: true, email: true, role: true },
      });
    }

    return { ...order, updated_by_user };
  }

  /**
   * Récupère une commande par sa référence
   */
  async findByReference(reference: string) {
    if (!reference) {
      throw new BadRequestException('La référence de la commande est requis');
    }

    const order = await this.findByReferenceOrNull(reference);

    if (!order) {
      throw new NotFoundException(`Commande est introuvable`);
    }

    // La lecture ci-dessous embarque le jeton Expo pour le seul listener
    // KKiaPay : il ne sort jamais par cette méthode publique.
    return sansIdentifiantsPush(order);
  }

  /**
   * Variante NON-LEVANTE de findByReference : renvoie `null` si la commande
   * n'existe pas (au lieu de lever NotFound). Indispensable au traitement webhook
   * KKiaPay pour distinguer une commande INCONNUE (erreur permanente → ack sans
   * retry) d'une erreur DB TRANSITOIRE (Neon → à relancer). Ne PAS confondre avec
   * une erreur d'infra : ici un `null` = référence absente, pas un blip réseau.
   *
   * @param options.inclurePanierAnnuleParClient  Rend aussi un panier annulé
   *   par le client et supprimé (avant le 25/11, ou par le personnel), payé
   *   ou non (`ANNULEE_PAR_CLIENT_SUPPRIMEE_WHERE`) ; depuis le 25/11, il
   *   reste actif et se trouve sans l'option. Réservé au traitement d'un
   *   paiement KKiaPay : un paiement validé APRÈS l'annulation doit être
   *   rattaché à sa commande (paiement enregistré, commande payée, donc
   *   sortie de la relance et de nouveau visible), et non acquitté comme
   *   « commande introuvable ». Sans cela, le centre d'appels la réactivait
   *   en paiement à la caisse et le client payait deux fois.
   */
  async findByReferenceOrNull(
    reference: string,
    options: { inclurePanierAnnuleParClient?: boolean } = {},
  ) {
    if (!reference) return null;

    return this.prisma.order.findFirst({
      where: options.inclurePanierAnnuleParClient
        ? {
            reference,
            OR: [{ entity_status: { not: EntityStatus.DELETED } }, ANNULEE_PAR_CLIENT_SUPPRIMEE_WHERE],
          }
        : {
            reference,
            entity_status: { not: EntityStatus.DELETED },
          },
      include: {
        order_items: {
          include: {
            dish: true,
          },
        },
        paiements: true,
        // Le jeton Expo sert à pousser « Commande confirmée » au client au
        // moment du paiement (cf. KkiapayOrderListenerService), et à rien
        // d'autre : cette commande repart ensuite sur les sockets, que
        // `OrderWebSocketService` nettoie, et dans la réponse de la
        // confirmation manuelle, que le listener nettoie, comme
        // `findByReference`.
        customer: {
          include: { notification_settings: { select: { expo_push_token: true } } },
        },
        // Liste blanche : la commande repart sur les sockets au paiement.
        restaurant: { select: RESTAURANT_COMMANDE_SELECT },
      },
    });
  }

  /**
   * Recherche et filtre les commandes
   */
  /**
   * Liste des commandes actives pour la page Opérations du backoffice.
   * Retourne (sans pagination, non tri sortBy) toutes les commandes d'un resto
   * dont le statut est en cours (ACCEPTED → IN_DELIVERY), avec la Course
   * et le Delivery associé si présents (pour grouper par course côté UI).
   *
   * 🔒 Ni `Order.recovery_code` ni `Delivery.delivery_pin` (le code que LE
   * CLIENT donne au livreur à la remise, même valeur) : cette liste part à
   * tous les écrans du restaurant, et aucun écran du back office ni de la
   * caisse ne s'en sert (conception du 24/10, 11.2). Le code du client reste
   * lisible par l'ADMIN dans le détail d'une course.
   */
  async findActiveForOperations(restaurantId?: string): Promise<Order[]> {
    const activeStatuses: OrderStatus[] = [
      OrderStatus.ACCEPTED,
      OrderStatus.IN_PROGRESS,
      OrderStatus.READY,
      OrderStatus.PICKED_UP,
      OrderStatus.COLLECTED,
    ];
    return this.prisma.order.findMany({
      where: {
        status: { in: activeStatuses },
        entity_status: { not: EntityStatus.DELETED },
        ...(restaurantId && { restaurant_id: restaurantId }),
      },
      omit: { recovery_code: true },
      include: {
        customer: {
          select: { id: true, first_name: true, last_name: true, phone: true, email: true, image: true },
        },
        // Coordonnées : « arrivée vers 12 h 38 » du livreur (écran Opérations).
        restaurant: { select: { id: true, name: true, image: true, address: true, latitude: true, longitude: true } },
        // `cooking_time` : alimente le minuteur « En préparation » du back office.
        order_items: { include: { dish: { select: { id: true, name: true, image: true, price: true, cooking_time: true } } } },
        paiements: true,
        delivery: {
          omit: { delivery_pin: true },
          include: {
            course: {
              include: {
                deliverer: {
                  select: {
                    id: true, reference: true, first_name: true, last_name: true, phone: true, image: true,
                    last_location: true, last_location_at: true,
                    // Appli du livreur (SuiviOperationsService), retirés de la réponse.
                    dernier_signal_at: true, protocole_appli: true,
                  },
                },
                // Tournée « 1 sur 3 livrée » (SuiviOperationsService), retirée de la réponse.
                deliveries: { select: { statut: true } },
                // Offre en attente : « Proposée à Koffi » (SuiviOperationsService).
                offer_attempts: {
                  where: { status: CourseOfferStatus.PENDING },
                  orderBy: { offered_at: 'desc' },
                  take: 1,
                  select: { expires_at: true, deliverer: { select: { first_name: true } } },
                },
              },
            },
          },
        },
      },
      orderBy: { created_at: 'desc' },
    }) as unknown as Promise<Order[]>;
  }

  /**
   * Caissière encaisse le livreur pour une commande en espèce (payment_method = OFFLINE).
   * Cascade :
   *   - Order.paied = true + paied_at = now
   *   - Order.status → COMPLETED (si pas déjà) + completed_at
   *   - Émet order:updated pour rafraîchir en temps réel le backoffice Opérations
   *
   * @throws BadRequestException si l'order est déjà payée ou n'est pas en OFFLINE.
   * @throws ForbiddenException si la commande appartient à un autre restaurant
   *   que celui du compte (compte de restaurant).
   *
   * ⚠️ Aucun écran ne l'appelle plus : la caisse est passée à POST
   * /paiements/add le 9 juin, et le crochet du back office n'a jamais été
   * branché. Elle reste pour les caisses qui tourneraient encore sur un paquet
   * plus ancien. Elle ne crée aucune ligne de paiement.
   */
  async markPaidCash(id: string, amount: number | undefined, user: User | undefined) {
    const order = await this.prisma.order.findUnique({ where: { id } });
    if (!order) throw new NotFoundException('Commande introuvable');
    // ⚠️ Cloisonnement absent jusqu'ici : un compte du restaurant A soldait et
    // terminait une commande du restaurant B.
    assertCanAccessRestaurant(user, order.restaurant_id);
    if (order.entity_status === EntityStatus.DELETED) {
      throw new BadRequestException('Commande supprimée');
    }
    // Jamais payée ni terminée après coup : une commande annulée se traite en
    // litige, comme dans la confirmation d'un encaissement livreur.
    if (order.status === OrderStatus.CANCELLED) {
      throw new BadRequestException('Commande annulée : elle ne peut pas être encaissée.');
    }
    if (order.paied) {
      throw new BadRequestException('Commande déjà payée');
    }
    if (order.payment_method !== PaymentMethod.OFFLINE) {
      throw new BadRequestException(
        'Cet endpoint n\'est utilisable que pour les commandes en espèce (OFFLINE)',
      );
    }

    const now = new Date();
    const isAlreadyCompleted = order.status === OrderStatus.COMPLETED;

    const updated = await this.prisma.order.update({
      where: { id },
      data: {
        paied: true,
        paied_at: now,
        ...(!isAlreadyCompleted && {
          status: OrderStatus.COMPLETED,
          completed_at: now,
        }),
      },
      include: {
        // Liste blanche : la commande repart dans la réponse et sur les sockets.
        customer: { select: CLIENT_COMMANDE_SELECT },
        restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        order_items: { include: { dish: true } },
      },
    });

    // Log d'audit : si un montant est fourni et diffère du montant attendu
    if (amount !== undefined && Math.abs(amount - updated.amount) > 0.01) {
      this.logger.warn(
        `Order ${updated.reference} : montant reçu ${amount} ≠ montant dû ${updated.amount}`,
      );
    }

    // Encaissement cash confirmé → comptabiliser l'usage du code promo
    // (cas où la commande OFFLINE n'est pas passée par une transition ACCEPTED).
    // Idempotent ; isolé.
    try {
      await this.promoCodeService.activateUsageForOrder(updated);
    } catch (e) {
      this.logger.error(`Sync usage promo (markPaidCash) échoué pour ${updated.id}: ${e?.message}`);
    }

    // Event WebSocket pour que le drawer/cards se rafraîchissent côté backoffice
    this.orderWebSocketService.emitOrderUpdated(updated as Order);

    return updated;
  }

  /**
   * Clients dont le nom (prénom et nom du compte) porte tous les mots
   * cherchés, ACCENTS IGNORÉS : « kone » trouve « Koné », ce que la
   * comparaison de Prisma ne sait pas faire. Lus à part, puis cherchés par
   * identifiant dans les commandes.
   *
   * `null` = comparaison directe, telle qu'écrite : aucun mot, trop de clients
   * pour une liste d'identifiants (saisie très courte), ou lecture en échec.
   */
  private async clientsAuNom(mots: string[]): Promise<string[] | null> {
    if (!mots.length) return null;
    const PLAFOND = 1000;
    const nom = Prisma.sql`translate(lower(coalesce(first_name, '') || ' ' || coalesce(last_name, '')), ${LETTRES_ACCENTUEES}, ${LETTRES_NUES})`;
    const conditions = motifsDuNom(mots).map((motif) => Prisma.sql`${nom} LIKE ${motif}`);
    try {
      const lignes = await this.prisma.$queryRaw<{ id: string }[]>(
        Prisma.sql`SELECT id FROM "Customer" WHERE ${Prisma.join(conditions, ' AND ')} LIMIT ${PLAFOND + 1}`,
      );
      return lignes.length > PLAFOND ? null : lignes.map((ligne) => ligne.id);
    } catch (e) {
      this.logger.warn(`Recherche des clients par nom : lecture en échec, comparaison directe (${(e as Error)?.message})`);
      return null;
    }
  }

  async findAll(filters: QueryOrderDto, user?: User): Promise<QueryResponseDto<Order>> {
    const {
      reference,
      status,
      type,
      customerId,
      restaurantId,
      minAmount,
      maxAmount,
      page = 1,
      limit = 10,
      pagination = true,
      sortBy = 'created_at',
      sortOrder = 'desc',
      startDate = startOfMonth(new Date()),
      endDate = new Date(),
    } = filters;

    const recherche = lireRecherche(filters.search);
    // Sans période choisie, la liste montre le mois en cours. Une recherche,
    // elle, doit retrouver la commande d'un client quelle que soit sa date :
    // la borne du mois ne s'applique alors plus.
    const toutesLesDates = !!recherche && !filters.startDate && !filters.endDate;

    const where: Prisma.OrderWhereInput = {
      entity_status: { not: EntityStatus.DELETED },
      ...(status && { status }),
      ...(type && { type }),
      ...(customerId && { customer_id: customerId }),
      ...(minAmount && { amount: { gte: minAmount } }),
      ...(maxAmount && { amount: { lte: maxAmount } }),
      ...(restaurantId && { restaurant_id: restaurantId }),
      ...(reference && !recherche && {
        reference: {
          contains: reference,
          mode: 'insensitive',
        },
      }),
    };

    // Recherche libre (nom ou numéro du client, référence...) : règles dans
    // recherche-commande.rules.ts. Ajoutée en ET, elle se compose avec tous
    // les autres filtres et avec la visibilité du rôle.
    if (recherche) {
      ajouterAuEt(where, [
        conditionRecherche(recherche, {
          sansCoordonnees: coordonneesMasquees(user?.role),
          clientsAuNom: await this.clientsAuNom(motsDeRecherche(recherche)),
        }),
      ]);
    }

    // Rôles habilités à voir les commandes en attente (suivi client) : ADMIN +
    // CALL CENTER. Règle unique du serveur (`brouillons.rules.ts`), partagée
    // avec la relance des paniers et la salle socket des relances.
    const canSeePending = peutVoirLesBrouillons(user);

    // Les brouillons app (auto:true, PENDING) sont masqués par défaut, SAUF si un
    // rôle habilité les demande EXPLICITEMENT via status=PENDING.
    const adminWantsPending = canSeePending && status === OrderStatus.PENDING;

    // Filtre « source » (site, appli, téléphone) : prime sur `auto`. Sans lui,
    // le filtre historique ci-dessous, inchangé (canal-commande.rules.ts).
    if (filters.source) {
      ajouterAuEt(where, conditionsFiltreSource(filters.source, { avecBrouillons: adminWantsPending }));
    }
    else if (filters.auto === undefined) {
      if (!adminWantsPending) {
        where.OR = [
          { auto: false },
          {
            AND: [
              { auto: true },
              { status: { not: OrderStatus.PENDING } } // N'affiche pas les brouillons de l'appli
            ]
          }
        ];
      }
      // adminWantsPending : pas de bloc OR → where.status=PENDING laisse passer les brouillons.
    }
    // Si on filtre explicitement pour l'appli (ex: stats spécifiques)
    else if (filters.auto === true) {
      where.auto = true;
      if (!adminWantsPending) {
        where.status = { not: OrderStatus.PENDING }; // Sans demande explicite de PENDING par un rôle habilité → pas de brouillons
      }
    }
    // Si on filtre explicitement pour le Call Center
    else if (filters.auto === false) {
      where.auto = false;
    }

    if (startDate && endDate && !toutesLesDates) {
      where.created_at = {
        gte: startDate,
        lte: new Date(new Date(endDate).setHours(23, 59, 59, 999)),
      };
    }

    // 🔒 Visibilité PENDING : ADMIN + CALL_CENTER voient les commandes « en attente ».
    // Pour tout AUTRE rôle, on exclut PENDING via un AND de premier niveau (se compose
    // avec le filtre `status` explicite + le bloc `auto`). ⚠️ Doit rester aligné sur
    // `canSeePending` ci-dessus : sinon un rôle habilité demande PENDING d'un côté et se
    // le fait exclure ici → résultat vide (le bug vécu pour le CALL_CENTER).
    //
    // Le panier annulé par le client avant de payer reste actif depuis le 25/11 :
    // le restaurant ne l'a jamais reçu (il était en attente), il ne le voit pas
    // davantage annulé. Écrit en positif, sûr avec un canal vide.
    if (!canSeePending) {
      where.AND = [
        ...(Array.isArray(where.AND) ? where.AND : where.AND ? [where.AND] : []),
        { status: { not: OrderStatus.PENDING } },
        PAS_PANIER_ANNULE_PAR_CLIENT_WHERE,
      ];
    }

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: {
          order_items: {
            include: {
              dish: true,
            },
          },
          paiements: true,
          customer: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              phone: true,
              email: true,
              image: true,
            },
          },
          restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        },
        ...(pagination
          ? {
            skip: (page - 1) * limit,
            take: limit,
          }
          : {}),
        orderBy: {
          [sortBy]: sortOrder,
        },
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      data: orders,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Recherche et filtre les commandes d'un client
   */
  async findAllByCustomer(
    req: Request,
    filters: QueryOrderCustomerDto,
  ): Promise<QueryResponseDto<Order>> {
    const {
      status: statusFilter,
      startDate,
      endDate,
      minAmount,
      maxAmount,
      page = 1,
      limit = 10,
    } = filters;

    const customerId = (req.user as Customer).id;
    const where: Prisma.OrderWhereInput = {
      customer_id: customerId,
      entity_status: { not: EntityStatus.DELETED },

      ...(statusFilter && {
        ...(statusFilter == 'processing'
          ? {
            status: {
              in: [
                OrderStatus.PENDING,
                OrderStatus.ACCEPTED,
                OrderStatus.IN_PROGRESS,
                OrderStatus.READY,
                OrderStatus.PICKED_UP,
              ],
            },
          }
          : statusFilter == 'completed'
            ? {
              status: {
                in: [OrderStatus.COLLECTED, OrderStatus.COMPLETED],
              },
            }
            : statusFilter == 'cancelled'
              ? { status: OrderStatus.CANCELLED }
              : {}),
      }),

      ...(startDate &&
        endDate && {
        created_at: {
          gte: new Date(startDate),
          lte: new Date(endDate),
        },
      }),

      ...(minAmount && { amount: { gte: minAmount } }),
      ...(maxAmount && { amount: { lte: maxAmount } }),
    };

    const [orders, total] = await Promise.all([
      this.prisma.order.findMany({
        where,
        include: {
          order_items: {
            include: {
              dish: true,
            },
          },
          paiements: true,
          customer: {
            select: {
              id: true,
              first_name: true,
              last_name: true,
              phone: true,
              email: true,
              image: true,
            },
          },
          restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        },
        skip: (page - 1) * limit,
        take: limit,
        orderBy: {
          created_at: 'desc',
        },
      }),
      this.prisma.order.count({ where }),
    ]);

    return {
      data: orders,
      meta: {
        total,
        page,
        limit,
        totalPages: Math.ceil(total / limit),
      },
    };
  }

  /**
   * Met à jour une commande client
   */
  async updateClient(id: string, orderUpdatedDto: OrderUpdatedDto) {
    const { delivery_fee, date, status, ...rest } = orderUpdatedDto;
    const order = await this.findById(id);

    // 1. Gestion de la Date (Reconstruction identique)
    let finalDate: Date;
    if (date && typeof date === 'string') {
      finalDate = new Date(date);
    } else {
      finalDate = new Date(order.date!);
      if (order.time) {
        const [hours, minutes] = order.time.split(':').map(Number);
        finalDate.setHours(hours, minutes, 0, 0);
      }
    }

    let statusUpdateData = {};
    if (status === OrderStatus.ACCEPTED) {
      if (order.status !== OrderStatus.PENDING) {
        throw new ConflictException("Cette commande ne peut plus être confirmée.");
      }
      statusUpdateData = {
        status: OrderStatus.ACCEPTED,
        accepted_at: new Date(),
      };
    }

    const updatedOrder = await this.prisma.order.update({
      where: { id: order.id },
      data: {
        ...rest,
        ...statusUpdateData,
        date: finalDate,
        time: finalDate.toISOString().split('T')[1].substring(0, 5),
        updated_at: new Date(),
      },
      include: {
        order_items: { include: { dish: true } },
        paiements: true,
        customer: true,
      },
    });

    this.orderEvent.orderUpdatedEvent(updatedOrder, orderUpdatedDto);
    this.orderWebSocketService.emitOrderUpdated(updatedOrder);

    // 🔊 Signal spécifique pour la tablette du restaurant
    if (status === OrderStatus.ACCEPTED) {
      this.orderWebSocketService.emitStatusUpdate(updatedOrder, order.status);
      // Commande confirmée → comptabiliser l'usage du code promo.
      try {
        await this.promoCodeService.activateUsageForOrder(updatedOrder);
      } catch (e) {
        this.logger.error(`Sync usage promo (updateClient ACCEPTED) échoué pour ${order.id}: ${e?.message}`);
      }
    }

    return updatedOrder;
  }
  /**
   * Met à jour une commande.
   *
   * @param options.skipStatusCheck  Si `true`, la garde "statut modifiable" est
   *   désactivée (réservé à l'admin : un admin peut corriger une commande
   *   COMPLETED / COLLECTED / CANCELLED pour rectifier une erreur de saisie,
   *   un audit comptable, etc.). Le controller met ce flag à `true` UNIQUEMENT
   *   si le user JWT a le rôle ADMIN. Sans lui, les statuts modifiables
   *   dépendent du rôle de `options.user` (`peutModifierCommande` : le centre
   *   d'appels modifie aussi une commande annulée, qui reste annulée).
   * @param options.user  Compte du personnel : un compte de restaurant ne
   *   modifie que les commandes de SON restaurant. Sans effet pour le back
   *   office.
   */
  async update(
    id: string,
    updateOrderDto: UpdateOrderDto,
    options: { skipStatusCheck?: boolean; userId?: string; user?: User } = {},
  ) {
    // Un panier annulé par le client (supprimé des listes) s'ouvre ici pour
    // les seuls rôles de la relance : c'est par cette route qu'on le reprend.
    const order = await this.findById(id, {
      inclurePanierAnnuleParClient: peutVoirLesBrouillons(options.user),
    });
    // ⚠️ Cloisonnement absent jusqu'ici : un compte du restaurant A modifiait
    // (et pouvait rendre payée) la commande du restaurant B. Contrôle AVANT
    // celui du statut, pour ne rien apprendre d'une commande étrangère.
    assertCanAccessRestaurant(options.user, order.restaurant_id);
    // Extraire les champs qui ne sont pas des colonnes directes de la table Order
    const {
      paiement_id,
      delivery_fee,
      items,
      customer_id,
      restaurant_id,
      user_id,
      auto,
      points,
      promotion_id,
      code_promo,
      retirer_coupon,
      ...rest
    } = updateOrderDto;

    /**
     * Le STATUT ne se modifie jamais par cette route : il a la sienne
     * (`PATCH /orders/:id/status`), qui porte les transitions et leurs effets.
     * Le DTO ne le déclare pas, et le `ValidationPipe` (whitelist) le retire
     * déjà du corps ; on le retire aussi ici, pour qu'un appel interne ou un
     * réglage du pipe ne puisse pas, par exemple, réactiver une commande
     * annulée en la modifiant.
     */
    delete (rest as { status?: unknown }).status;

    // Vérifier que la commande peut être modifiée (admin peut bypasser).
    // Règle partagée avec le back office : helpers/modification-commande.rules.ts
    if (!options.skipStatusCheck && !peutModifierCommande(options.user?.role, order.status)) {
      throw new ConflictException(motifRefusModification(options.user?.role, order.status));
    }

    /**
     * COMMANDE À LIVRER PASSÉE À EMPORTER OU SUR PLACE (demande du 27/10) :
     * déjà dans une course, elle en est retirée (DetachementCommandeService).
     * Lu ici, avant tout le reste, pour refuser tout de suite, administrateur
     * compris, quand le sac est déjà avec le livreur ou qu'un livreur Turbo est
     * engagé. Rien n'est écrit à ce stade.
     */
    const quitteUneLivraison = quitteLaLivraison(order.type, rest.type);
    const detachement =
      (await this.detachementCommande?.examiner({
        orderId: order.id,
        typeAvant: order.type,
        typeApres: rest.type,
        auteur: options.user ?? null,
      })) ?? null;

    /**
     * RETOUCHE D'UNE COMMANDE ANNULÉE (centre d'appels, demande du 01/10).
     *
     * Elle reste annulée, et rien de ce que l'annulation a soldé ne doit
     * bouger :
     *  - son ORIGINE ne change pas : passer en manuel retirerait la taxe,
     *    referait le total et préviendrait la relance et le restaurant comme
     *    pour une reprise au téléphone ;
     *  - son état de PAIEMENT est figé (voir après l'écriture) : le
     *    remboursement ou le bon de remplacement ont été faits sur le paiement
     *    d'alors, et `paied` décide encore de la suppression.
     * L'administrateur garde son contournement complet, inchangé.
     */
    /**
     * RÉACTIVATION D'UN PANIER ANNULÉ PAR LE CLIENT (demande du 01/10).
     *
     * Seule exception à la règle ci-dessous : le client a annulé dans
     * l'application un panier qu'il n'a jamais payé, le centre d'appels le
     * joint et il veut toujours sa commande. « Modifier la commande » avec
     * `auto: false` (la reprise au téléphone) la RÉACTIVE : de nouveau active,
     * acceptée, taxe à zéro, total refait, paiement à la caisse, et les effets
     * d'une reprise de panier en attente (`signalerReprise`). L'annulation
     * n'avait rien soldé d'autre que le coupon (aucun paiement, aucun point,
     * aucun gain), consommé de nouveau dans la même transaction.
     *
     * ADMIN ou CALL_CENTER, et panier encore relançable (409 sinon). Toute
     * autre modification d'une commande annulée suit la règle ci-dessous.
     */
    const reactivation = auto === false && estPanierAnnuleParClient(order);

    /**
     * REPRISE PAR LE PERSONNEL (bascule « auto » vers « manuel »), voir plus
     * bas. Décidée ici parce que les articles et les frais de livraison en
     * dépendent.
     */
    const passeEnManuel = auto === false && order.auto === true;
    /**
     * ⚠️ Commande du site à payer à la livraison (19/10) : le client a validé
     * ce total sur le site, frais de service compris, et le livreur le lui
     * réclamera. La reprendre au téléphone ne doit pas le changer. Vaut aussi
     * quand elle est réactivée après une annulation par le client.
     *  - TAXE : retirée comme pour toute reprise (demande du 24/10) ;
     *  - ARTICLES : le formulaire les renvoie toujours ; inchangés, la commande
     *    garde ses lignes d'origine, comme à la réactivation. Recalculées au
     *    prix de la carte, elles factureraient un plat ou un supplément offert,
     *    et un prix de carte changé depuis la commande ;
     *  - LIVRAISON : le formulaire remplace les frais par l'aperçu
     *    (`GET /orders/frais-livraison`), qui ne connaît pas le client : une
     *    offre réservée à son niveau de fidélité, ou limitée par client, y est
     *    sautée, et une offre a pu expirer pendant l'attente. Tant que
     *    l'adresse, le restaurant et le type ne changent pas, les frais de la
     *    commande restent.
     * Si l'agent change les articles ou la livraison, le total est refait et
     * l'agent est averti d'un cadeau désormais facturé.
     */
    // Depuis le 26/11, de même pour une commande de l'application à
    // confirmer (`a_confirmer`) : le client a validé ce total dans l'appli.
    const fraisAcceptesSurLeSite =
      passeEnManuel && siteOuRepere(order) && order.payment_method === PaymentMethod.OFFLINE;

    /**
     * CHANGER LE COUPON D'UNE COMMANDE (demande du 02/10).
     *
     * Le coupon n'était figé qu'à défaut : à la création seulement (25/09).
     * Désormais « Modifier la commande » applique un code promo ou un bon
     * (`code_promo`) sur une commande qui n'en a pas, le retire
     * (`retirer_coupon`), ou le remplace (les deux). Mêmes briques et mêmes
     * règles qu'à la création : un seul coupon, jamais avec des points ni une
     * promotion, remise calculée par le serveur sur les articles FINAUX de la
     * requête (jamais la livraison), consommation et restitution dans la
     * transaction de la modification, journal avec l'agent.
     *
     * Jamais sur une commande payée (le client a réglé un total), ni annulée
     * (l'annulation a déjà rendu le coupon). Droit : celui de la création
     * (COMMANDES CREATE), vérifié ici parce que la route n'exige que
     * UPDATE_FULL.
     */
    const codeCoupon = normaliserCode(code_promo);
    const retraitCoupon = retirer_coupon === true;
    const changementCoupon = retraitCoupon || codeCoupon !== '';
    // Réactiver, c'est reprendre la commande telle qu'elle était : son coupon
    // est reconsommé (ou perdu) par ce chemin, qui a ses propres règles.
    if (reactivation && changementCoupon) {
      throw new ConflictException("Reprenez d'abord la commande, puis changez son coupon.");
    }
    if (changementCoupon) {
      this.orderCoupon.assertPeutChangerCoupon(options.user);
      if (order.status === OrderStatus.CANCELLED) {
        throw new ConflictException('Commande annulée : la réduction ne peut plus changer.');
      }
      // Payée en tout ou partie : un paiement réussi suffit, même si `paied`
      // n'a pas encore suivi (reste dû).
      const paiementReussi = (order.paiements ?? []).some((p) => p.status === PaiementStatus.SUCCESS);
      if (order.paied || paiementReussi) {
        throw new ConflictException('Commande déjà payée : la réduction ne peut plus changer.');
      }
      if (retraitCoupon && !order.code_promo) {
        throw new ConflictException("Cette commande n'a pas de coupon à retirer.");
      }
      if (codeCoupon && order.code_promo && !retraitCoupon) {
        throw new ConflictException("Cette commande a déjà un coupon : retirez-le avant d'en appliquer un autre.");
      }
      if (codeCoupon && ((Number(order.points) || 0) > 0 || order.promotion_id)) {
        throw new ConflictException('Non-cumul : cette commande utilise déjà des points (ou une promotion).');
      }
      // Remise sans coupon, ni points, ni promotion (donnée ancienne) : on ne
      // sait pas d'où elle vient, on ne lui ajoute rien.
      if (codeCoupon && !retraitCoupon && (Number(order.discount) || 0) > 0) {
        throw new ConflictException(
          "Cette commande porte déjà une réduction qui n'est pas un coupon : elle ne peut pas en recevoir.",
        );
      }
    }

    if (reactivation) {
      if (!peutVoirLesBrouillons(options.user)) {
        throw new ForbiddenException(
          "Seuls le centre d'appels et les administrateurs reprennent une commande annulée par le client.",
        );
      }
      await this.orderRelance.verifierReactivable(order.id, options.user!);
    }

    const retoucheApresAnnulation =
      !options.skipStatusCheck && order.status === OrderStatus.CANCELLED && !reactivation;
    if (
      retoucheApresAnnulation &&
      auto !== undefined &&
      auto !== null &&
      Boolean(auto) !== Boolean(order.auto)
    ) {
      throw new ConflictException(
        "L'origine d'une commande annulée ne peut pas être changée.",
      );
    }

    /**
     * CHANGEMENT DE CLIENT (27/11) : la commande passe à un autre client,
     * choisi ou créé par le back office (autre numéro, autre nom).
     *
     * Coupon figé à la création (décision du 25/09) : un bon est nominatif et
     * un code promo est compté par client, changer de client fausserait les
     * deux. Même refus pour ce que l'ancien client a engagé de sa fidélité sur
     * cette commande (points dépensés ou gagnés, cadeau). Il faut annuler
     * (tout lui est rendu) et recréer. Règles : changement-client.rules.ts.
     */
    const nouveauClientId = changeDeClient(order.customer_id, customer_id) ? customer_id! : null;
    let nouveauClient: Pick<Customer, 'id' | 'first_name' | 'last_name' | 'phone' | 'email' | 'entity_status'> | null = null;
    if (nouveauClientId) {
      let refus = motifRefusChangementClient({ codePromo: order.code_promo, pointsUtilises: order.points });
      if (!refus) {
        const [mouvementsFidelite, recompenses] = await Promise.all([
          this.prisma.loyaltyPoint.count({ where: { order_id: order.id } }),
          this.prisma.reward.count({ where: { order_id: order.id } }),
        ]);
        refus = motifRefusChangementClient({ mouvementsFidelite, recompenses });
      }
      if (refus) throw new ConflictException(refus);

      nouveauClient = await this.prisma.customer.findFirst({
        where: { id: nouveauClientId, entity_status: { not: EntityStatus.DELETED } },
        select: { id: true, first_name: true, last_name: true, phone: true, email: true, entity_status: true },
      });
      if (!nouveauClient) {
        throw new BadRequestException('Client introuvable ou compte supprimé.');
      }
      // Client bloqué (24/12) : on ne lui passe pas non plus une commande existante.
      if (estBloque(nouveauClient)) throw new ForbiddenException(MESSAGE_COMMANDE_CLIENT_BLOQUE);
    }

    // Même raison pour le restaurant : un code promo réservé à certains
    // restaurants, vérifié à la création, ne doit pas suivre la commande dans
    // un restaurant où il n'est pas valable. Les bons valent partout.
    if (restaurant_id && order.code_promo && restaurant_id !== order.restaurant_id) {
      const usage = await this.prisma.promoCodeUsage.findFirst({
        where: { order_id: order.id },
        select: { promo_code_id: true },
      });
      const promo = usage
        ? await this.prisma.promoCode.findUnique({
            where: { id: usage.promo_code_id },
            select: { restaurant_ids: true },
          })
        : null;
      const autorises = promo?.restaurant_ids ?? [];
      if (autorises.length > 0 && !autorises.includes(restaurant_id)) {
        throw new ConflictException(
          "Le code promo de cette commande n'est pas valable dans ce restaurant. Annulez la commande et créez-en une nouvelle.",
        );
      }
    }

    // Si des items sont fournis, recalculer les order_items
    // Les colonnes de prix figé voyagent avec la ligne recréée. Sans elles, une
    // simple modification de commande au backoffice effaçait ce que le client
    // avait payé, et le chiffre d'affaires se remettait à lire le prix VIVANT
    // du catalogue pour cette commande.
    let orderItemsData: {
      dish_id: string;
      quantity: number;
      amount: number;
      unit_price: number;
      options_price: number;
      line_total: number;
      epice: boolean;
      supplements: any[];
      options: any[];
    }[] | null = null;
    let newNetAmount: number | null = null;
    /** Assiette des remises des articles recalculés (plats et options, suppléments exclus). */
    let assietteRecalculee: ReturnType<typeof assietteDesRemises> | null = null;
    // Menus étudiants (24/12) : lignes recalculées et plats, pour un nouveau coupon.
    let lignesRecalculees: { dish_id: string; total: number }[] | null = null;
    let menusEtudiantsRecalcules: Set<string> | null = null;

    /**
     * RÉACTIVATION, articles renvoyés par le formulaire (revue du 01/10).
     *
     * « Modifier la commande » renvoie toujours les articles. Inchangés, la
     * commande garde ses lignes d'origine : les lignes offertes restent à 0 F
     * et leurs cadeaux, rendus par l'annulation, sont consommés de nouveau
     * (409 s'ils ne sont plus disponibles). Modifiés, les lignes sont
     * recalculées au prix de la carte : un cadeau dont le plat ou le
     * supplément reste au panier y est facturé, et l'agent en est averti
     * (`avertissement_reprise`) pour l'annoncer au client.
     *
     * Même règle pour la reprise d'une commande du site à payer à la
     * livraison (`fraisAcceptesSurLeSite`) : le total validé sur le site ne
     * bouge pas tant que l'agent ne touche pas aux articles. Ses cadeaux n'ont
     * pas été rendus (aucune annulation) : rien à consommer de nouveau.
     */
    const lignesGardables = reactivation || fraisAcceptesSurLeSite;
    const articlesInchanges = lignesGardables && !!items?.length && memesArticles(order.order_items, items);
    const cadeauxFactures =
      lignesGardables && !!items?.length && !articlesInchanges ? cadeauxRefactures(order.order_items, items) : [];

    if (items && items.length > 0 && !articlesInchanges) {
      // Récupérer les plats correspondants
      const dishIds = items.map((item) => item.dish_id);
      const dishes = await this.prisma.dish.findMany({
        where: {
          id: { in: dishIds },
          entity_status: EntityStatus.ACTIVE,
        },
      });

      // MENUS COMPOSABLES : le backoffice ne renvoie pas les choix du client,
      // il ne sait pas encore les afficher. Sans cette reprise, modifier la
      // quantité d'une ligne effacerait la sauce et le format déjà payés, et
      // amputerait le montant de la commande d'autant.
      //
      // Appariement par plat, dans l'ordre : deux lignes du même plat sur une
      // commande sont interchangeables du point de vue des options, puisque
      // c'est justement ce qui les distingue qui est repris.
      const optionsParPlat = new Map<string, string[][]>();
      for (const ligne of (order as { order_items?: { dish_id: string; options?: unknown }[] }).order_items ?? []) {
        const choix = Array.isArray(ligne.options)
          ? (ligne.options as { id?: string }[]).map((o) => o.id).filter((v): v is string => !!v)
          : [];
        if (!choix.length) continue;
        const file = optionsParPlat.get(ligne.dish_id) ?? [];
        file.push(choix);
        optionsParPlat.set(ligne.dish_id, file);
      }
      const itemsAvecOptions = items.map((item) => {
        if (item.option_item_ids?.length) return item;
        const file = optionsParPlat.get(item.dish_id);
        const repris = file?.shift();
        return repris ? { ...item, option_item_ids: repris } : item;
      });

      // Calculer les détails de la commande.
      // skipExclusionCheck : on édite une commande existante — un supplément
      // acheté légitimement avant d'être exclu du plat doit pouvoir être conservé.
      // Il vaut aussi mode ÉDITION pour les options : une sauce passée en
      // rupture depuis la commande ne doit pas empêcher de la modifier.
      const { orderItems, netAmount } =
        await this.orderHelper.calculateOrderDetails(itemsAvecOptions, dishes, {
          skipExclusionCheck: true,
        });

      orderItemsData = orderItems.map((item) => ({
        dish_id: item.dish_id,
        quantity: item.quantity,
        amount: item.amount,
        unit_price: item.dishPrice,
        options_price: item.supplementsPrice,
        line_total: item.lineTotal,
        epice: item.epice,
        supplements: item.supplements,
        options: item.options ?? [],
      }));
      newNetAmount = netAmount;
      assietteRecalculee = assietteDesRemises(orderItems);
      lignesRecalculees = orderItems.map((oi) => ({ dish_id: oi.dish_id, total: oi.lineTotal }));
      menusEtudiantsRecalcules = idsMenusEtudiants(dishes);
    }

    // Si le type n'est pas DELIVERY, forcer les frais de livraison à 0
    const isDelivery = (rest.type ?? order.type) === OrderType.DELIVERY;
    // Commande du site à payer à la livraison : ses frais restent tant que la
    // livraison ne change pas (voir `fraisAcceptesSurLeSite`).
    const memeLivraison =
      (rest.type === undefined || rest.type === order.type) &&
      (!restaurant_id || restaurant_id === order.restaurant_id) &&
      (rest.address === undefined || texteAdresse(rest.address) === texteAdresse(order.address));
    const garderFraisLivraison = fraisAcceptesSurLeSite && memeLivraison;
    const finalDeliveryFee = isDelivery
      ? garderFraisLivraison
        ? (order.delivery_fee ?? 0)
        : (delivery_fee ?? order.delivery_fee ?? 0)
      : 0;

    // Construire les données de mise à jour (uniquement les champs Prisma valides)
    const updateData: any = {
      ...rest,
      delivery_fee: finalDeliveryFee,
      estimated_delivery_time: this.orderHelper.calculateEstimatedTime(
        rest?.estimated_delivery_time ?? '',
      ),
      estimated_preparation_time: this.orderHelper.calculateEstimatedTime(
        rest?.estimated_preparation_time ?? '',
      ),
      updated_at: new Date(),
      // Audit : staff ayant fait cette modification (transmis par le contrôleur).
      ...(options.userId ? { updated_by: options.userId } : {}),
    };

    // Ajouter les relations si fournies
    if (customer_id) updateData.customer = { connect: { id: customer_id } };
    /**
     * Autre client : le nom, le téléphone et le courriel inscrits sur la
     * commande (lus par la caisse, le livreur, Turbo) sont les siens, jamais
     * ceux de l'ancien client, qui resteraient si la requête ne les renvoyait
     * pas. Le nom saisi par l'agent passe d'abord. Le téléphone est celui de
     * son profil, au format du serveur : c'est ce numéro qui le désigne, et
     * la saisie de l'agent peut l'écrire autrement (« 07 07… »).
     */
    if (nouveauClient) {
      const telephone = nouveauClient.phone || rest.phone?.trim();
      updateData.phone = telephone;
      updateData.fullname = nomSurLaCommande(rest.fullname, nouveauClient, telephone);
      updateData.email = rest.email?.trim() || nouveauClient.email || null;
    }
    if (restaurant_id) updateData.restaurant = { connect: { id: restaurant_id } };
    if (user_id) updateData.user = { connect: { id: user_id } };
    /**
     * ORIGINE DE LA COMMANDE : application (`auto`) ou saisie du personnel.
     *
     * ⚠️ Une commande `auto` encore au statut PENDING est un PANIER de
     * l'application, et la liste des commandes la CACHE volontairement (§
     * `findAll`). Rebasculer une commande en attente vers « application » la
     * ferait donc disparaître de tous les écrans du personnel, sans rien dire
     * : personne ne la retrouverait, et le client attendrait. On refuse, en
     * expliquant le seul chemin sûr.
     */
    if (auto === true && order.status === OrderStatus.PENDING) {
      throw new BadRequestException(
        "Cette commande est encore en attente : la rattacher à l'application la retirerait de la liste, où elle serait introuvable. Confirmez-la d'abord, puis changez son origine.",
      );
    }
    if (auto !== undefined) updateData.auto = auto;

    /**
     * REPRISE PAR LE PERSONNEL : la commande devient une commande du
     * personnel, avec exactement les règles de la saisie au backoffice.
     *
     *  - la TAXE tombe à zéro. Le serveur n'en calcule aucune quand la
     *    commande est saisie par un agent (`user_id` renseigné à la
     *    création) : une commande reprise doit atterrir dans le même état,
     *    sinon deux commandes identiques portent des totaux différents selon
     *    le chemin qu'elles ont pris.
     *  - le MONTANT suit. Sans ça, la commande garderait dans son total une
     *    taxe qu'aucun écran n'affiche plus, et le client paierait un écart
     *    que personne ne saurait expliquer.
     *  - le STATUT passe à ACCEPTED. Reprendre une commande au téléphone,
     *    c'est la confirmer.
     *  - le PAIEMENT passe à la caisse s'il reste à payer (après l'écriture
     *    principale, voir plus bas).
     *
     * Uniquement sur la BASCULE (`passeEnManuel`, plus haut), et jamais
     * l'inverse : réenregistrer une commande déjà manuelle ne doit pas
     * refaire ces gestes.
     */
    /**
     * ⚠️ Demande du 24/10 : la taxe tombe TOUJOURS au passage en manuel, y
     * compris pour une commande du site à payer à la livraison (la règle du
     * 19/10 qui la gardait est annulée) et pour une livraison déjà prête avec
     * un livreur Chicken Nation (l'appli du livreur et la caisse relisent le
     * montant). Deux exceptions seulement, annoncées à l'agent :
     *  - commande déjà PAYÉE en ligne : le client a réglé la taxe, la retirer
     *    laisserait un trop-perçu à rembourser ;
     *  - livraison déjà CONFIÉE À TURBO : Turbo ne relit jamais le montant à
     *    encaisser qui lui a été envoyé. Sauf si la même modification la passe
     *    à emporter ou sur place : la commande quitte Turbo (groupe annulé chez
     *    eux, ou modification refusée) et ses frais de livraison tombent.
     */
    const confieeATurbo =
      passeEnManuel &&
      !reactivation &&
      order.type === OrderType.DELIVERY &&
      !quitteUneLivraison &&
      !!(await this.prisma.delivery.findFirst({
        where: { order_id: order.id, course: { turbo_escalated_at: { not: null } } },
        select: { id: true },
      }));
    const montantEngage =
      passeEnManuel &&
      // Un panier réactivé n'a jamais été payé ni préparé : rien d'engagé.
      !reactivation &&
      (order.paied || confieeATurbo);
    const garderTaxe = montantEngage;
    const avertissementTaxe =
      montantEngage && (order.tax ?? 0) > 0
        ? order.paied
          ? "Commande déjà payée en ligne : la taxe reste, le client l'a réglée."
          : 'Livraison confiée à Turbo : le montant à encaisser ne peut plus changer.'
        : null;
    if (passeEnManuel) {
      if (!garderTaxe) updateData.tax = 0;
      /**
       * ⚠️ On ne REMBOBINE jamais une commande plus avancée. Forcer ACCEPTED
       * sur une commande terminée la rouvrirait, sur une commande annulée la
       * ressusciterait. Le cas réel est le panier de l'application laissé en
       * attente, que le centre d'appels reprend et confirme.
       */
      if (order.status === OrderStatus.PENDING || reactivation) {
        const repriseLe = new Date();
        updateData.status = OrderStatus.ACCEPTED;
        updateData.accepted_at = repriseLe;
        /**
         * PANIER RATTRAPÉ (03/11) : la commande naît au moment de la reprise.
         *
         * Un panier resté dans « À relancer » n'était pas une commande : ni
         * le restaurant ni la cuisine ne l'avaient. Garder la création du
         * panier comptait tout ce temps comme « Attente acceptation » dans
         * les statistiques, et rangeait la commande à l'heure du panier.
         * Même geste que le paiement en ligne différé : `created_at` prend
         * l'instant de la reprise, `submitted_at` garde celui du panier.
         * Seulement pour un brouillon (même critère que le journal de la
         * relance) : une commande déjà payée ou déjà chez le restaurant
         * garde sa date.
         */
        if (estBrouillon(order) || reactivation) {
          updateData.submitted_at = order.submitted_at ?? order.created_at;
          updateData.created_at = repriseLe;
        }
      }
      if (reactivation) {
        // L'historique de l'annulation reste au journal de la relance
        // (REPRISE) et au journal d'audit (COMMANDE_REACTIVEE).
        Object.assign(updateData, {
          entity_status: EntityStatus.ACTIVE,
          deleted_at: null,
          cancelled_at: null,
          cancelled_by: null,
          cancelled_reason: null,
        });
      }
    }

    /**
     * Taxe à retenir pour tout recalcul de total plus bas : celle de la
     * commande, ou zéro si elle vient de passer en manuel (montant non engagé,
     * frais pas acceptés sur le site).
     */
    const taxeEffective = passeEnManuel && !garderTaxe ? 0 : (order.tax ?? 0);

    /**
     * Articles FINAUX de la requête : recalculés, ou ceux de la commande. Le
     * total vaut toujours articles moins remise, plus taxe effective et
     * livraison.
     */
    const netFinal = newNetAmount ?? (order.net_amount ?? 0);
    const totalPour = (remise: number) => Number(netFinal - remise + taxeEffective + finalDeliveryFee);

    // Les articles ne changent pas, mais la taxe si : le total doit être refait
    // ici, le bloc de recalcul ci-dessous ne s'exécutant que sur un panier modifié.
    // De même pour une commande du site dont l'agent a changé la livraison :
    // ses nouveaux frais entrent dans le total (sinon le total et la colonne
    // des frais divergent, et Turbo facture un prix des plats faux).
    const fraisLivraisonChanges =
      fraisAcceptesSurLeSite && finalDeliveryFee !== (order.delivery_fee ?? 0);
    if (
      passeEnManuel &&
      (!garderTaxe || fraisLivraisonChanges) &&
      !(orderItemsData && newNetAmount !== null)
    ) {
      updateData.amount = totalPour(order.discount ?? 0);
    }

    // Si les items ont été recalculés, mettre à jour le montant et les order_items
    if (orderItemsData && newNetAmount !== null) {
      const discount = order.discount ?? 0;
      // La remise est figée (sauf si cette requête retire le coupon) : un
      // panier réduit sous son montant donnerait un total négatif. Refus,
      // avant toute écriture.
      if (!retraitCoupon && discount > 0 && newNetAmount < discount) {
        throw new ConflictException(
          `La réduction de cette commande (${Math.round(discount).toLocaleString('fr-FR')} F) dépasserait le montant des articles (${Math.round(newNetAmount).toLocaleString('fr-FR')} F). Annulez la commande et créez-en une nouvelle.`,
        );
      }

      updateData.net_amount = Number(newNetAmount);
      updateData.amount = totalPour(discount);

      // Supprimer les anciens items et créer les nouveaux
      updateData.order_items = {
        deleteMany: {},
        create: orderItemsData,
      };
    }

    /**
     * NOUVEAU COUPON : vérifié ICI, sur les articles finaux et le restaurant
     * retenu, avec la fonction de l'aperçu et de la création. Un refus arrête
     * tout, rien n'est écrit. Consommé dans la transaction, plus bas.
     *
     * Remplacement : les usages de cette commande, rendus dans la même
     * transaction, ne comptent pas dans la limite par client, pour que le même
     * code puisse être réappliqué sur des articles changés.
     */
    const clientDuCoupon = customer_id ?? order.customer_id;
    const restaurantDuCoupon = restaurant_id ?? order.restaurant_id;
    //
    // Menus étudiants (24/12) : le nouveau coupon porte sur le reste du panier.
    // Un coupon déjà posé reste tel quel (figé à la création, décision du 25/09).
    const lignesDeLaCommande = order.order_items ?? [];
    const remisable = codeCoupon
      ? partRemisable({
          netAmount: netFinal,
          lignes: lignesRecalculees ?? lignesDeLaCommande.map((l) => ({ dish_id: l.dish_id, total: totalDeLigne(l) })),
          assiette: assietteRecalculee ?? assietteDesLignes(lignesDeLaCommande),
          menusEtudiants:
            menusEtudiantsRecalcules ??
            idsMenusEtudiants(lignesDeLaCommande.flatMap((l) => (l.dish ? [l.dish] : []))),
        })
      : null;
    const nouveauCoupon: CouponResolu | null = codeCoupon && remisable
      ? await this.orderCoupon.resoudre({
          code: codeCoupon,
          customerId: clientDuCoupon,
          netAmount: remisable.montant,
          assiette: remisable.assiette,
          restaurantId: restaurantDuCoupon,
          ignorerCommandeId: retraitCoupon ? order.id : null,
          menusEtudiants: remisable.menusEtudiants,
        })
      : null;
    // Statut après cette écriture : une commande encore en attente verra son
    // code promo compté à l'acceptation, comme un panier de l'application.
    const statutApres: OrderStatus = updateData.status ?? order.status;
    const compterUsage = statutApres !== OrderStatus.PENDING;

    const includeEcriture = {
      order_items: {
        include: {
          dish: true,
        },
      },
      paiements: true,
      customer: true,
    } satisfies Prisma.OrderInclude;

    let coupon: ReconsommationCoupon | null = null;
    let retrait: RetraitCoupon | null = null;
    let consommation: ConsommationCoupon | null = null;
    /**
     * Livraison retirée de sa course dans la MÊME transaction que l'écriture
     * de la commande, et en premier (la course, puis la commande : l'ordre
     * des verrous de la remise au comptoir et du planificateur). Si la course
     * ou la commande a changé entre-temps, rien n'est écrit (409).
     *
     * Aucune livraison lue au début : la commande est revendiquée dans cette
     * même transaction, pour qu'un passage du planificateur qui la met en
     * course au même instant ne laisse jamais une commande à emporter dans
     * une course (voir `verifierHorsCourse`).
     */
    const retirerDeLaCourse = async (tx: Prisma.TransactionClient) => {
      if (detachement) await this.detachementCommande!.retirerDansTransaction(tx, detachement);
      else if (quitteUneLivraison) {
        await this.detachementCommande?.verifierHorsCourse(tx, { orderId: order.id, typeApres: rest.type as OrderType });
      }
    };
    let updatedOrder = await this.ecrireEnRetirantDeLaCourse(detachement, async () =>
      changementCoupon
      ? await this.prisma.$transaction(async (tx) => {
          await retirerDeLaCourse(tx);
          /**
           * Revendication : l'état lu tient encore (même coupon, même statut,
           * toujours impayée). Deux agents qui appliquent un coupon en même
           * temps passent l'un après l'autre : le second lit un coupon déjà
           * posé et s'arrête. Le code est écrit dès maintenant pour que la
           * condition du second ne tienne plus ; `order.update` le réécrit à
           * l'identique.
           */
          const tenu = await tx.order.updateMany({
            where: {
              id: order.id,
              code_promo: order.code_promo ?? null,
              status: order.status,
              paied: false,
              paiements: { none: { status: PaiementStatus.SUCCESS } },
            },
            data: { code_promo: nouveauCoupon?.code ?? null },
          });
          if (tenu.count !== 1) {
            throw new ConflictException('Cette commande vient de changer : rechargez-la avant de modifier sa réduction.');
          }
          // Dans l'ordre : l'ancien est rendu, puis le nouveau consommé. Si le
          // nouveau est refusé, la transaction entière est annulée : rien n'est
          // rendu, l'ancien coupon reste sur la commande.
          let remise = Number(order.discount) || 0;
          if (retraitCoupon) {
            retrait = await this.orderCoupon.retirerDansTransaction(tx, order);
            remise = Math.max(0, remise - retrait.remise);
          }
          if (nouveauCoupon) {
            consommation = await this.orderCoupon.consommer(tx, {
              coupon: nouveauCoupon,
              orderId: order.id,
              customerId: clientDuCoupon,
              restaurantId: restaurantDuCoupon,
              compter: compterUsage,
            });
            remise += nouveauCoupon.remise;
          }
          updateData.discount = Number(Math.min(netFinal, remise));
          updateData.code_promo = nouveauCoupon?.code ?? null;
          updateData.amount = totalPour(updateData.discount);
          return tx.order.update({ where: { id: order.id }, data: updateData, include: includeEcriture });
        })
      : reactivation
      ? await this.prisma.$transaction(async (tx) => {
          await retirerDeLaCourse(tx);
          // Revendication : un seul geste réactive, et seulement un panier
          // toujours annulé par le client (ni payé, ni repris entre-temps).
          // Elle efface le marqueur « annulée par le client » : depuis le 25/11
          // le panier est déjà actif, c'est ce marqueur qui fait perdre la
          // seconde reprise simultanée (409, le bon débité une seule fois).
          const revendique = await tx.order.updateMany({
            where: { id: order.id, ...PANIER_ANNULE_PAR_CLIENT_WHERE },
            data: { entity_status: EntityStatus.ACTIVE, deleted_at: null, cancelled_by: null },
          });
          if (revendique.count !== 1) {
            throw new ConflictException('Cette commande vient de changer : rechargez-la avant de la reprendre.');
          }
          // Cadeaux rendus par l'annulation : consommés de nouveau si les
          // lignes offertes restent (articles non recalculés), 409 sinon.
          if (!orderItemsData) {
            await reprendreCadeaux(tx, order, cadeauxDesLignes(order.order_items));
          }
          coupon = await this.orderCoupon.reconsommerALaReactivation(tx, order);
          if (coupon && !coupon.consomme && coupon.remise > 0) {
            // Remise retirée : le total la récupère, le code ne reste pas
            // affiché sur une commande qui n'en profite plus.
            const retrait = Math.min(coupon.remise, Number(order.discount) || 0);
            updateData.discount = Math.max(0, (Number(order.discount) || 0) - retrait);
            updateData.amount = Number(updateData.amount ?? order.amount) + retrait;
            updateData.code_promo = null;
          }
          return tx.order.update({ where: { id: order.id }, data: updateData, include: includeEcriture });
        })
      : await this.ecrireSansChangerLaRemise(
          order,
          updateData,
          includeEcriture,
          /**
           * REPRISE AU TÉLÉPHONE (hors réactivation, qui revendique déjà) :
           * l'acceptation est décidée sur la commande LUE au début, puis les
           * articles et les frais ont été recalculés. Entre-temps, un collègue
           * a pu l'annuler (« Annuler la commande »), ou le client
           * (« Modifier ma commande »). Sans condition, la reprise écrasait
           * l'annulation : commande annulée de nouveau acceptée, transmise au
           * restaurant, alors que son coupon et ses cadeaux venaient d'être
           * rendus. L'écriture exige donc l'état lu ; sinon 409.
           */
          passeEnManuel ? { status: order.status, entity_status: order.entity_status, auto: true } : undefined,
          detachement || quitteUneLivraison ? retirerDeLaCourse : undefined,
        ),
    );

    // Si le montant a changé (recalcul des items, frais de livraison, etc.),
    // re-synchroniser le flag `paied` selon la somme des paiements SUCCESS :
    //  - amount augmenté > total perçu → paied = false (reste dû à encaisser)
    //  - amount baissé sous le total perçu → paied = true (trop perçu existe en BD)
    // Sans ce recompute, la commande modifiée garde son ancien `paied` et le drawer
    // affiche un mauvais solde.
    //
    // ⚠️ Jamais sur une commande annulée retouchée par le centre d'appels : son
    // paiement est soldé par l'annulation (remboursement, ou bon du montant
    // payé si le remboursement a échoué). Un total relevé la rendrait « non
    // payée », donc supprimable, alors qu'un paiement réussi y est rattaché ;
    // un total baissé la rendrait « payée ».
    if (updateData.amount !== undefined && !retoucheApresAnnulation) {
      updatedOrder = await this.recomputeOrderPaiedFlag(updatedOrder.id);
    }

    /**
     * REPRISE PAR LE PERSONNEL, suite : le PAIEMENT passe à la caisse.
     *
     * Une commande de l'application gardait son paiement en ligne. Or la
     * caisse (backoffice et appareil Sunmi) n'ouvre son formulaire
     * d'encaissement qu'aux commandes payées au restaurant : la caissière ne
     * pouvait plus rien enregistrer, et le client restait invité à payer dans
     * l'application alors que le livreur ou la caisse allait encaisser.
     *
     * Seulement s'il RESTE à payer :
     *  - commande non payée, et somme des paiements réussis sous le total. Un
     *    paiement en ligne partiel ne la retient plus en ligne : la caisse
     *    encaisse le reste (elle retranche le déjà perçu) ;
     *  - aucun encaissement de livreur en attente de confirmation : il se
     *    confirme déjà depuis l'onglet Paiement, sans dépendre du moyen ;
     *  - ni annulée, ni venue de HubRise (commandes légitimement en ligne).
     *
     * Décidé sur l'ÉTAT de la commande enregistrée (manuelle et encore en
     * ligne), pas sur la seule bascule : si cette seconde écriture échoue
     * (coupure de la base), réenregistrer la commande suffit à la réparer. La
     * règle est idempotente, et une commande du personnel naît déjà payable
     * au restaurant : elle ne fait rien sur les autres.
     *
     * Écrit APRÈS la modification principale, pour qu'un `payment_method`
     * venu du corps de la requête ne la défasse pas. Les conditions sont dans
     * le `where` : un paiement arrivé entre-temps l'emporte.
     *
     * Jamais l'inverse : rattacher une commande à l'application ne la remet
     * pas en paiement en ligne, ce serait refermer la caisse.
     */
    const dejaPercu = (updatedOrder.paiements ?? [])
      .filter((p) => p.status === PaiementStatus.SUCCESS)
      .reduce((somme, p) => somme + (p.total ?? p.amount ?? 0), 0);
    const resteAPayer = updatedOrder.amount - dejaPercu > PAYMENT_AMOUNT_TOLERANCE;
    if (
      updatedOrder.auto === false &&
      updatedOrder.payment_method === PaymentMethod.ONLINE &&
      !updatedOrder.paied &&
      !updatedOrder.hubrise_order_id &&
      updatedOrder.status !== OrderStatus.CANCELLED &&
      resteAPayer
    ) {
      const repriseEnCaisse = await this.prisma.order.updateMany({
        where: {
          id: order.id,
          auto: false,
          payment_method: PaymentMethod.ONLINE,
          paied: false,
          hubrise_order_id: null,
          status: { not: OrderStatus.CANCELLED },
          paiements: { none: { status: PaiementStatus.PENDING } },
        },
        data: { payment_method: PaymentMethod.OFFLINE },
      });
      if (repriseEnCaisse.count > 0) {
        updatedOrder = { ...updatedOrder, payment_method: PaymentMethod.OFFLINE };
      }
    }

    // Envoyer l'événement de mise à jour de statut de commande
    this.orderEvent.orderUpdatedEvent(updatedOrder, updateOrderDto);

    // Émettre via WebSocket
    this.orderWebSocketService.emitOrderUpdated(updatedOrder);

    const auteurId = options.userId ?? options.user?.id ?? null;
    if (passeEnManuel) void this.signalerReprise(order, updatedOrder, auteurId, { reactivation });

    if (changementCoupon) {
      const r = retrait as RetraitCoupon | null;
      const c = consommation as ConsommationCoupon | null;
      if (r) {
        void this.orderCoupon.signalerRetrait({ order: updatedOrder, retrait: r, acteur: options.user ?? null });
      }
      if (c) {
        this.orderCoupon.signalerUsage({
          order: updatedOrder,
          consommation: c,
          acteur: options.user ?? null,
          requete: { methode: 'PATCH', chemin: `/orders/${order.id}`, statut: 200 },
        });
        // Déjà acceptée ou plus loin : l'usage est compté (idempotent, comme
        // après la création). En attente : il le sera à l'acceptation.
        if (compterUsage && c.type === 'PROMO_CODE') {
          try {
            await this.promoCodeService.activateUsageForOrder(updatedOrder);
          } catch (e) {
            this.logger.error(`Sync usage promo (coupon appliqué en modification) échoué pour ${order.id}: ${(e as Error)?.message}`);
          }
        }
      }
    }

    if (reactivation) {
      const c = coupon as ReconsommationCoupon | null;
      if (c) {
        this.orderCoupon.signalerReactivation({ order: updatedOrder, coupon: c, acteur: options.user ?? null });
      }
      this.orderRelance.journaliserReactivation({
        commande: order,
        acteur: options.user ?? null,
        coupon: c ? { code: c.code ?? '', type: c.type ?? 'INCONNU', consomme: c.consomme, remise: c.remise } : null,
        ...(cadeauxFactures.length > 0 && { cadeauxFactures }),
      });
      const perteRemise = !!c && !c.consomme && c.remise > 0;
      const avertissements: string[] = [];
      if (perteRemise) avertissements.push(avertissementReprise(c!, updatedOrder.amount));
      if (cadeauxFactures.length > 0) {
        avertissements.push(avertissementCadeaux(cadeauxFactures, updatedOrder.amount, !perteRemise));
      }
      if (avertissementTaxe) avertissements.push(avertissementTaxe);
      if (avertissements.length > 0) {
        return { ...updatedOrder, avertissement_reprise: avertissements.join(' ') };
      }
    }
    // Commande du site reprise avec d'autres articles : un cadeau resté au
    // panier est désormais facturé. L'agent annonce le nouveau total.
    if (!reactivation && cadeauxFactures.length > 0) {
      return {
        ...updatedOrder,
        avertissement_reprise: [
          avertissementCadeaux(cadeauxFactures, updatedOrder.amount, true, false),
          avertissementTaxe,
        ]
          .filter(Boolean)
          .join(' '),
      };
    }
    if (avertissementTaxe) return { ...updatedOrder, avertissement_reprise: avertissementTaxe };
    return updatedOrder;
  }

  /**
   * Écriture de la commande quand elle quitte une course (type changé) :
   *  - course confiée à Turbo : leur groupe est annulé chez eux JUSTE AVANT
   *    l'écriture, après toutes les vérifications (refus de Turbo : 409, rien
   *    n'est écrit) ;
   *  - après l'écriture : annonces, course vide annulée, autres commandes
   *    d'une course Turbo relancées ;
   *  - écriture refusée après l'annulation chez Turbo : la course est relancée
   *    avec toutes ses commandes, puis le refus remonte.
   * Sans course à quitter : l'écriture seule, comme avant.
   */
  private async ecrireEnRetirantDeLaCourse<T>(detachement: DetachementPrevu | null, ecrire: () => Promise<T>): Promise<T> {
    if (!detachement || !this.detachementCommande) return ecrire();
    await this.detachementCommande.annulerChezTurbo(detachement);
    let ecrit: T;
    try {
      ecrit = await ecrire();
    } catch (err) {
      await this.detachementCommande.apresEcriture(detachement, { ecrit: false });
      throw err;
    }
    await this.detachementCommande.apresEcriture(detachement, { ecrit: true });
    return ecrit;
  }

  /**
   * Écriture d'une modification qui ne touche PAS au coupon.
   *
   * Depuis que la remise peut changer en modification (02/10), un total refait
   * ici (`amount`, calculé avec la remise LUE au début) peut écraser le travail
   * d'un autre agent : A retire le coupon (remise 0, total plein), B, qui avait
   * ouvert la commande avant, change une quantité et enregistre un total qui
   * déduit encore l'ancienne remise. La commande se retrouverait sans coupon
   * mais avec sa remise dans le total (ou l'inverse : coupon consommé, remise
   * perdue).
   *
   * Dès que le total est réécrit, l'écriture exige donc que la remise et le
   * code lus tiennent encore (même geste que l'annulation par le client :
   * condition dans le `where`, P2025 rendu en 409). Sans total à réécrire,
   * rien de ce qui dépend de la remise ne bouge : écriture ordinaire.
   *
   * `etatLu` : état que la commande doit encore avoir (reprise au téléphone),
   * ajouté à la même condition, avec son propre message.
   */
  private async ecrireSansChangerLaRemise<I extends Prisma.OrderInclude>(
    order: { id: string; code_promo: string | null; discount: number | null },
    updateData: Prisma.OrderUpdateInput,
    include: I,
    etatLu?: Pick<Prisma.OrderWhereInput, 'status' | 'entity_status' | 'auto'>,
    /** Écrit dans la même transaction, avant la commande (livraison retirée de sa course). */
    avant?: (tx: Prisma.TransactionClient) => Promise<void>,
  ): Promise<Prisma.OrderGetPayload<{ include: I }>> {
    const totalRefait = updateData.amount !== undefined;
    const ecriture = {
      where: {
        id: order.id,
        ...(totalRefait && { code_promo: order.code_promo ?? null, discount: order.discount ?? 0 }),
        ...etatLu,
      },
      data: updateData,
      include,
    };
    try {
      if (avant) {
        return await this.prisma.$transaction(async (tx) => {
          await avant(tx);
          return tx.order.update(ecriture);
        });
      }
      return await this.prisma.order.update(ecriture);
    } catch (e) {
      if ((totalRefait || etatLu) && e instanceof Prisma.PrismaClientKnownRequestError && e.code === 'P2025') {
        throw new ConflictException(
          etatLu
            ? 'Cette commande vient de changer : rechargez-la avant de la reprendre.'
            : 'Cette commande vient de changer : rechargez-la avant de la modifier.',
        );
      }
      throw e;
    }
  }

  /**
   * REPRISE AU TÉLÉPHONE, prévenir qui doit l'être.
   *
   *  - Les agents de relance, si c'était un panier non payé : la prise
   *    s'efface, le journal note la reprise, leurs listes se relisent.
   *  - Le restaurant, si la commande vient d'être confirmée (PENDING vers
   *    ACCEPTED) : il ne l'avait jamais vue (un brouillon ne lui parvient pas).
   *    Changement de statut sur socket, puis `orderStatusUpdatedEvent`, comme
   *    une acceptation ordinaire : son écouteur déduit les points utilisés
   *    dans le panier (idempotent par commande), sonne la cloche et, pour un
   *    ancien brouillon (`etait_brouillon`), envoie la notification « Nouvelle
   *    commande » qui n'était pas partie à la création. Le CRM, qui l'écoute
   *    aussi, se resynchronise sans effet de plus.
   *  - L'usage du code promo est comptabilisé, comme dans `updateStatus`
   *    (idempotent lui aussi).
   *
   * Sans cet événement, les points du panier n'étaient déduits qu'à la
   * clôture : le client pouvait, entre-temps, payer un autre panier avec les
   * mêmes points et profiter deux fois de la remise.
   *
   * Ne lève jamais : la commande est déjà enregistrée.
   */
  private async signalerReprise(
    avant: Order,
    apres: Order,
    auteurId: string | null,
    options: { reactivation?: boolean } = {},
  ): Promise<void> {
    // Un panier annulé par le client et réactivé se signale exactement comme
    // un panier en attente qu'on reprend : le restaurant ne l'avait jamais vu.
    const reactivation = options.reactivation === true;
    const etaitBrouillon = estBrouillon(avant) || reactivation;
    if (etaitBrouillon) {
      void this.orderRelance.noterReprise(
        avant.id,
        auteurId,
        reactivation ? annotationReactivation(avant) : null,
      );
    }
    const depuisAttente = avant.status === OrderStatus.PENDING || reactivation;
    if (!depuisAttente || apres.status !== OrderStatus.ACCEPTED) return;

    this.orderWebSocketService.emitStatusUpdate(apres, OrderStatus.PENDING);

    try {
      await this.promoCodeService.activateUsageForOrder(apres);
    } catch (e) {
      this.logger.error(`Sync usage promo (reprise au téléphone) échoué pour ${apres.id}: ${(e as Error)?.message}`);
    }

    try {
      // Relue avec les mêmes listes blanches qu'un changement de statut : la
      // cloche range la commande dans chaque notification, la fiche complète
      // du client n'a rien à y faire.
      const commande = await this.prisma.order.findUnique({
        where: { id: apres.id },
        include: {
          order_items: { include: { dish: true } },
          paiements: true,
          customer: { select: CLIENT_COMMANDE_SELECT },
          restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        },
      });
      if (!commande) return;
      this.orderEvent.orderStatusUpdatedEvent({
        order: commande,
        etait_brouillon: etaitBrouillon,
        expo_token: null,
        voucher: null,
      });
    } catch (e) {
      this.logger.warn(`Avis de reprise non envoyés pour ${apres.reference}: ${(e as Error)?.message}`);
    }
  }

  /**
   * Re-synchronise le flag `paied` d'une commande selon la somme actuelle de ses
   * paiements SUCCESS. Utilisé après une modification d'amount (update commande)
   * ou un changement de paiement (update/delete paiement).
   *
   * Règle : paied = (sum(SUCCESS paiements) >= order.amount)
   * Si la commande devient payée et qu'elle n'avait pas de paied_at, on le pose
   * sur le paiement SUCCESS le plus récent. Si elle redevient non-payée, on remet
   * paied_at à null.
   */
  async recomputeOrderPaiedFlag(orderId: string) {
    const fresh = await this.prisma.order.findUnique({
      where: { id: orderId },
      include: {
        paiements: { where: { status: PaiementStatus.SUCCESS } },
      },
    });
    if (!fresh) {
      throw new NotFoundException('Commande introuvable');
    }
    const totalPaid = fresh.paiements.reduce(
      (sum, p) => sum + (p.total ?? p.amount ?? 0),
      0,
    );
    // Tolérance d'arrondi taxe app/back (= PAYMENT_AMOUNT_TOLERANCE, cf. paiements/helpers/encaissement.helper)
    const shouldBePaied = totalPaid >= fresh.amount - 50;
    if (shouldBePaied === fresh.paied) {
      // Rien à changer — on renvoie tout de même la commande détaillée pour
      // que l'appelant ait un objet à jour.
      const refreshed = await this.prisma.order.findUnique({
        where: { id: orderId },
        include: {
          order_items: { include: { dish: true } },
          paiements: true,
          customer: true,
        },
      });
      if (!refreshed) throw new NotFoundException('Commande introuvable');
      return refreshed;
    }
    const mostRecentSuccess = fresh.paiements.reduce<Date | null>(
      (latest, p) => {
        const at = p.created_at ?? null;
        if (!at) return latest;
        return !latest || at > latest ? at : latest;
      },
      null,
    );
    return this.prisma.order.update({
      where: { id: orderId },
      data: {
        paied: shouldBePaied,
        paied_at: shouldBePaied ? (fresh.paied_at ?? mostRecentSuccess ?? new Date()) : null,
      },
      include: {
        order_items: { include: { dish: true } },
        paiements: true,
        customer: true,
      },
    });
  }

  /**
   * Supprime une commande (soft delete)
   */
  async remove(id: string, user?: User) {
    const order = await this.findById(id);

    // Vérifier que la commande peut être supprimée
    if (order.paied === true) {
      throw new ConflictException(
        'Les commandes payées ne peuvent pas être supprimées',
      );
    }

    const orderDeleted = await this.prisma.order.update({
      where: { id: order.id },
      include: {
        customer: true,
      },
      data: { entity_status: EntityStatus.DELETED },
    });

    // Coupon rendu : bon recrédité, code promo décompté (la suppression ne le
    // faisait pas). Ne lève jamais : la commande est déjà supprimée.
    try {
      await this.orderCoupon.restituerPourCommande(
        {
          id: order.id,
          reference: order.reference,
          customer_id: order.customer_id,
          restaurant_id: order.restaurant_id,
        },
        { motif: 'SUPPRESSION', acteurId: user?.id ?? null, acteurRole: user?.role ?? null },
      );
    } catch (e) {
      this.logger.error(`Restitution du coupon (suppression) échouée pour ${order.id}: ${e?.message}`);
    }

    // Envoyer l'événement de suppression de commande
    this.orderEvent.orderDeletedEvent(order);

    // Émettre via WebSocket
    this.orderWebSocketService.emitOrderDeleted(order);

    return orderDeleted;
  }

  /**
   * Calcule les statistiques des commandes pour un tableau de bord
   */
  async getOrderStatistics(filters?: QueryOrderDto) {
    // Construire la clause where à partir des filtres
    const where: Prisma.OrderWhereInput =
      this.orderHelper.buildWhereClause(filters);

    // Exécuter les requêtes en parallèle pour les performances
    const [
      totalOrders,
      totalAmount,
      ordersByStatus,
      ordersByType,
      recentOrders,
      averageOrderValue,
      topDishes,
    ] = await Promise.all([
      // Nombre total de commandes
      this.prisma.order.count({ where: { paied: true, ...where } }),

      // Montant total des ventes
      this.prisma.order.aggregate({
        where: { paied: true, ...where },
        _sum: { amount: true },
      }),

      // Commandes par statut
      this.prisma.order.groupBy({
        by: ['status'],
        where: { paied: true, ...where },
        _count: true,
      }),

      // Commandes par type
      this.prisma.order.groupBy({
        by: ['type'],
        where: { paied: true, ...where },
        _count: true,
      }),

      // Commandes récentes
      this.prisma.order.findMany({
        where: { paied: true, ...where },
        orderBy: { created_at: 'desc' },
        take: 5,
        include: {
          customer: true,
          order_items: {
            include: { dish: true },
          },
        },
      }),

      // Valeur moyenne des commandes
      this.prisma.order.aggregate({
        where: { paied: true, ...where },
        _avg: { amount: true },
      }),

      // Plats les plus commandés
      this.prisma.orderItem
        .groupBy({
          by: ['dish_id'],
          where: {
            order: { paied: true, ...where },
          },
          _sum: {
            quantity: true,
          },
          orderBy: {
            _sum: {
              quantity: 'desc',
            },
          },
          take: 10,
        })
        .then(async (items) => {
          const dishIds = items.map((item) => item.dish_id);
          const dishes = await this.prisma.dish.findMany({
            where: { id: { in: dishIds } },
          });

          return items.map((item) => ({
            ...item,
            dish: dishes.find((d) => d.id === item.dish_id),
          }));
        }),
    ]);

    return {
      totalOrders,
      totalAmount: totalAmount._sum.amount || 0,
      ordersByStatus,
      ordersByType,
      recentOrders,
      averageOrderValue: averageOrderValue._avg.amount || 0,
      topDishes,
    };
  }

  async exportOrderReportToPDF(filters: QueryOrderDto) {
    const {
      startDate,
      endDate,
      sortBy = 'created_at',
      sortOrder = 'desc',
    } = filters;

    const where: Prisma.OrderWhereInput = {
      entity_status: { not: EntityStatus.DELETED },
      OR: [
        {
          AND: [{ paied: false }, { auto: false }],
        },
        {
          paied: true,
        },
      ],
    };

    if (startDate && endDate) {
      where.created_at = {
        gte: startDate,
        lte: new Date(new Date(endDate).setHours(23, 59, 59, 999)),
      };
    }

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        order_items: {
          include: {
            dish: true,
          },
        },
        paiements: true,
        customer: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            phone: true,
            email: true,
            image: true,
          },
        },
        restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        user: {
          select: {
            id: true,
            fullname: true,
            email: true,
            phone: true,
            image: true,
          },
        },
      },
      orderBy: {
        [sortBy]: sortOrder,
      },
    });

    // TODO:GENERATE PDF
    // const pdf = await this.pdfService.generatePdf(orders);
    // return pdf;
    return orders;
  }
  async exportOrderReportToExcel(filters: QueryOrderDto) {
    const {
      restaurantId,
      startDate,
      endDate,
      status,
      sortBy = 'created_at',
      sortOrder = 'desc',
    } = filters;

    const where: Prisma.OrderWhereInput = {
      entity_status: { not: EntityStatus.DELETED },
    };

    if (restaurantId) {
      where.restaurant_id = restaurantId;
    }

    if (status) {
      where.status = status;
    }

    if (startDate && endDate) {
      where.created_at = {
        gte: startDate,
        lte: new Date(new Date(endDate).setHours(23, 59, 59, 999)),
      };
    }

    // Filtre « source » : prime sur `auto` (canal-commande.rules.ts). L'export
    // n'écrit jamais les brouillons.
    if (filters.source) {
      ajouterAuEt(where, conditionsFiltreSource(filters.source, { avecBrouillons: false }));
    } else if (filters.auto === undefined) {
      where.OR = [
        { auto: false }, // Voit tout du Call Center
        {
          AND: [
            { auto: true },
            { status: { not: OrderStatus.PENDING } } // N'affiche pas les brouillons de l'appli
          ]
        }
      ];
    } else if (filters.auto === true) {
      where.auto = true;
      where.status = { not: OrderStatus.PENDING };
    } else if (filters.auto === false) {
      where.auto = false;
    }

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        order_items: {
          include: {
            dish: true,
          },
        },
        paiements: true,
        customer: {
          select: {
            id: true,
            first_name: true,
            last_name: true,
            phone: true,
            email: true,
            image: true,
          },
        },
        restaurant: { select: RESTAURANT_COMMANDE_SELECT },
        user: {
          select: {
            id: true,
            fullname: true,
            email: true,
            phone: true,
            image: true,
          },
        },
      },
      orderBy: {
        [sortBy]: sortOrder,
      },
    });

    // Génération du fichier Excel
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Rapport des commandes');

    // En-têtes
    worksheet.columns = [
      { header: 'Référence', key: 'reference', width: 20 },
      { header: 'Total TTC (FCFA)', key: 'amount', width: 18 },
      { header: 'Sous-total (FCFA)', key: 'net_amount', width: 18 },
      { header: 'Montant net (FCFA)', key: 'montant_net', width: 20 },
      { header: 'Frais de livraison (FCFA)', key: 'delivery_fee', width: 25 },
      { header: 'Taxe (FCFA)', key: 'tax', width: 15 },
      { header: 'Remise (FCFA)', key: 'discount', width: 15 },
      { header: 'Montant payé (FCFA)', key: 'paid_amount', width: 20 },
      { header: 'Date', key: 'date', width: 15 },
      { header: 'Client', key: 'client', width: 25 },
      { header: 'Contact', key: 'contact', width: 15 },
      { header: 'Email', key: 'email', width: 30 },
      { header: 'Restaurant', key: 'restaurant', width: 25 },
      { header: 'Source', key: 'source', width: 12 },
      { header: 'Mode de paiement', key: 'payment_mode', width: 25 },
    ];

    // Style de l'en-tête
    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF3B82F6' },
    };
    worksheet.getRow(1).alignment = {
      vertical: 'middle',
      horizontal: 'center',
    };

    // Variables pour les totaux
    let totalTTC = 0;
    let totalSousTotal = 0;
    let totalMontantNet = 0;
    let totalFraisLivraison = 0;
    let totalTaxe = 0;
    let totalRemise = 0;
    let totalPaye = 0;

    // Données
    orders.forEach((order) => {
      const montantNet = order.net_amount - order.discount;
      // Montant réellement payé par le client = Σ paiements SUCCESS (cohérent avec
      // le « Réellement perçu » du drawer). Les frais KKiaPay sont exclus.
      const montantPaye = (order.paiements || [])
        .filter((p) => p.status === 'SUCCESS')
        .reduce((s, p) => s + (p.amount || 0), 0);
      const clientName =
        [order.customer.first_name, order.customer.last_name]
          .filter(Boolean)
          .join(' ') || 'N/A';

      const paymentMethods = order.paiements.length > 0
        ? Array.from(new Set(order.paiements.map(p => p.source || p.mode))).join(', ')
        : 'N/A';

      worksheet.addRow({
        reference: order.reference,
        amount: order.amount,
        net_amount: order.net_amount,
        montant_net: montantNet,
        delivery_fee: order.delivery_fee,
        tax: order.tax,
        discount: order.discount,
        paid_amount: montantPaye,
        date: format(new Date(order.created_at), 'dd/MM/yyyy HH:mm', { locale: fr }),
        client: clientName,
        contact: order.customer.phone || 'N/A',
        email: order.customer.email || 'N/A',
        restaurant: order.restaurant.name,
        source: libelleSource(order),
        payment_mode: paymentMethods.toLowerCase(),
      });

      // Cumul des totaux
      totalTTC += order.amount;
      totalSousTotal += order.net_amount;
      totalMontantNet += montantNet;
      totalFraisLivraison += order.delivery_fee;
      totalTaxe += order.tax;
      totalRemise += order.discount;
      totalPaye += montantPaye;
    });

    // Formatage des colonnes monétaires (nombres avec séparateur de milliers)
    const currencyColumns = [
      'amount',
      'net_amount',
      'montant_net',
      'delivery_fee',
      'tax',
      'discount',
      'paid_amount',
    ];
    currencyColumns.forEach((col) => {
      const column = worksheet.getColumn(col);
      column.numFmt = '#,##0';
      column.alignment = { horizontal: 'right' };
    });

    // Ligne de totaux
    const totalRow = worksheet.addRow({
      reference: 'TOTAL',
      amount: totalTTC,
      net_amount: totalSousTotal,
      montant_net: totalMontantNet,
      delivery_fee: totalFraisLivraison,
      tax: totalTaxe,
      discount: totalRemise,
      paid_amount: totalPaye,
      date: '',
      client: '',
      contact: '',
      email: '',
      restaurant: '',
      source: '',
      payment_mode: '',
    });

    // Style de la ligne de totaux
    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE5E7EB' },
    };

    // Bordures pour toutes les cellules
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        };
      });
    });

    // Alternance de couleurs pour les lignes (sauf en-tête et total)
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > 1 && rowNumber < worksheet.rowCount) {
        if (rowNumber % 2 === 0) {
          row.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF9FAFB' },
          };
        }
      }
    });

    const buffer = await workbook.xlsx.writeBuffer();

    return {
      buffer,
      filename: `rapport-commandes-${new Date().toISOString().split('T')[0]}.xlsx`,
    };
  }


  /**
   * Export Excel des LIVRAISONS — pour le rapprochement avec Turbo (le prestataire).
   * Une ligne par commande DELIVERY : frais plein / remise offre / facturé + infos
   * livraison (service, zone, origine, destination, statut, livré le).
   */
  /**
   * Adresse d'une commande, lue de façon TOLÉRANTE.
   *
   * `Order.address` est une colonne `Json` qui contient en pratique une CHAÎNE
   * JSON (`JSON.stringify` côté app/backoffice/site). Selon l'origine de la
   * commande on peut donc recevoir une string OU un objet — d'où ce helper,
   * qui renvoie toujours un objet exploitable (vide si illisible).
   */
  private parseOrderAddress(raw: unknown): {
    title?: string;
    address?: string;
    street?: string;
    city?: string;
    note?: string;
  } {
    if (!raw) return {};
    if (typeof raw === 'object') return raw as Record<string, string>;
    if (typeof raw === 'string') {
      try {
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : { address: raw };
      } catch {
        return { address: raw }; // adresse en texte libre (ancien format)
      }
    }
    return {};
  }

  /**
   * RATTRAPAGE (04/08) : recalcule le frais de livraison PLEIN des commandes
   * livrées enregistrées SANS coût (delivery_fee_base nul/0) — héritage de
   * l'ancien override staff (base = facturé forcé = 0) et des saisies
   * manuelles d'avant le calcul serveur. Pose delivery_fee_base = tarif PLEIN
   * de production : zone TURBO si activée, GRILLE interne en secours — même
   * chaîne que la création de commande, SANS offre (contexte channel absent).
   * delivery_discount = base − facturé. Les zones Turbo sont mémoïsées 60 s
   * par restaurant (5 fetchs par passage, pas un par commande).
   *
   * NE TOUCHE JAMAIS aux montants clients (amount, net_amount, delivery_fee) :
   * uniquement les deux champs de bilan. UPDATE conditionné sur base nul/0
   * (claim atomique : idempotent, sûr en double backend, ne réécrase jamais
   * une valeur posée entre-temps). Dry-run par défaut.
   */
  async backfillDeliveryFees(opts: {
    dryRun?: boolean;
    startDate?: string;
    endDate?: string;
    limit?: number;
  } = {}) {
    const { dryRun = true, limit = 500 } = opts;

    const orders = await this.prisma.order.findMany({
      where: {
        type: OrderType.DELIVERY,
        entity_status: { not: EntityStatus.DELETED },
        status: { in: [OrderStatus.COLLECTED, OrderStatus.COMPLETED] },
        delivery_fee_base: 0,
        ...(opts.startDate || opts.endDate
          ? {
              created_at: {
                ...(opts.startDate ? { gte: new Date(opts.startDate) } : {}),
                ...(opts.endDate
                  ? { lte: new Date(new Date(opts.endDate).setHours(23, 59, 59, 999)) }
                  : {}),
              },
            }
          : {}),
      },
      select: {
        id: true,
        reference: true,
        address: true,
        delivery_fee: true,
        created_at: true,
        restaurant: {
          select: { id: true, name: true, latitude: true, longitude: true, schedule: true, apikey: true },
        },
      },
      orderBy: { created_at: 'asc' },
      take: limit,
    });

    let updated = 0;
    const skipped: { reference: string; raison: string }[] = [];
    const details: {
      reference: string;
      date: string;
      base_calculee: number;
      facture: number;
      remise: number;
    }[] = [];

    for (const order of orders) {
      const addr = this.parseOrderAddress(order.address) as Record<string, unknown>;
      const lat = Number(addr?.latitude);
      const long = Number(addr?.longitude);
      if (!Number.isFinite(lat) || !Number.isFinite(long) || (lat === 0 && long === 0)) {
        skipped.push({ reference: order.reference, raison: 'adresse sans coordonnées' });
        continue;
      }
      if (!order.restaurant) {
        skipped.push({ reference: order.reference, raison: 'restaurant absent' });
        continue;
      }

      let base = 0;
      try {
        // Même chaîne tarifaire que la production : zone Turbo si activée,
        // grille en secours. Pas de channel/orderAmount → aucune offre
        // appliquée, on obtient le tarif PLEIN.
        const frais = await this.deliveryFeeHelper.calculeFraisLivraison({
          lat,
          long,
          restaurant: order.restaurant,
        });
        base = Number(frais?.original_montant ?? frais?.montant ?? 0);
      } catch (e) {
        skipped.push({ reference: order.reference, raison: `tarif : ${(e as any)?.message}` });
        continue;
      }
      if (!(base > 0)) {
        skipped.push({ reference: order.reference, raison: 'aucun tarif (zone/grille) pour cette adresse' });
        continue;
      }

      const facture = Number(order.delivery_fee ?? 0);
      const remise = Math.max(0, base - facture);
      details.push({
        reference: order.reference,
        date: order.created_at.toISOString().slice(0, 10),
        base_calculee: base,
        facture,
        remise,
      });

      if (!dryRun) {
        const claim = await this.prisma.order.updateMany({
          where: { id: order.id, delivery_fee_base: 0 },
          data: { delivery_fee_base: base, delivery_discount: remise },
        });
        if (claim.count > 0) updated++;
      }
    }

    const totalRemise = details.reduce((s2, d) => s2 + d.remise, 0);
    return {
      dry_run: dryRun,
      scannees: orders.length,
      corrigees: dryRun ? 0 : updated,
      corrigeables: details.length,
      ignorees: skipped.length,
      remise_totale_rattrapee: totalRemise,
      ignorees_detail: skipped.slice(0, 30),
      apercu: details.slice(0, 50),
    };
  }

  async exportDeliveriesToExcel(filters: QueryOrderDto, user?: User) {
    const {
      restaurantId,
      startDate,
      endDate,
      status,
      sortBy = 'created_at',
      sortOrder = 'desc',
    } = filters;

    const where: Prisma.OrderWhereInput = {
      entity_status: { not: EntityStatus.DELETED },
      type: OrderType.DELIVERY,
    };
    if (restaurantId) where.restaurant_id = restaurantId;
    if (status) where.status = status;
    if (startDate && endDate) {
      where.created_at = {
        gte: startDate,
        lte: new Date(new Date(endDate).setHours(23, 59, 59, 999)),
      };
    }
    // FACTURATION : par défaut, UNIQUEMENT les livraisons RÉELLEMENT EFFECTUÉES —
    // COLLECTED (livrée, encaissement à confirmer) et COMPLETED (livrée + soldée).
    // Une commande en cours ou annulée n'a pas à peser dans le rapprochement Turbo.
    // Un statut explicitement demandé dans les filtres prime (l'admin sait ce
    // qu'il fait) ; PENDING reste réservé à l'ADMIN.
    if (!status) {
      where.status = { in: [OrderStatus.COLLECTED, OrderStatus.COMPLETED] };
    } else if (status === OrderStatus.PENDING && user?.role !== UserRole.ADMIN) {
      where.status = { in: [OrderStatus.COLLECTED, OrderStatus.COMPLETED] };
    }

    const orders = await this.prisma.order.findMany({
      where,
      include: {
        customer: { select: { first_name: true, last_name: true, phone: true } },
        restaurant: { select: { name: true } },
        delivery: {
          select: { statut: true, delivered_at: true, in_route_at: true, failure_reason: true },
        },
      },
      orderBy: { [sortBy]: sortOrder },
    });

    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Livraisons');

    worksheet.columns = [
      { header: 'Date', key: 'date', width: 18 },
      { header: 'Commande', key: 'reference', width: 20 },
      { header: 'Frais de base (FCFA)', key: 'fee_base', width: 20 },
      { header: 'Remise offre (FCFA)', key: 'fee_discount', width: 20 },
      { header: 'Frais facturé (FCFA)', key: 'fee_billed', width: 20 },
      // Service et Zone RETIRÉS : toutes les livraisons sont assurées par les
      // livreurs Turbo, la colonne n'apportait aucune information.
      { header: 'Restaurant', key: 'restaurant', width: 24 },
      { header: 'Destination', key: 'destination', width: 32 },
      { header: 'Client', key: 'client', width: 22 },
      { header: 'Téléphone', key: 'phone', width: 16 },
      { header: 'Statut livraison', key: 'delivery_status', width: 18 },
      { header: 'Livré le', key: 'delivered_at', width: 18 },
      { header: 'Source', key: 'source', width: 12 },
      { header: 'Payée', key: 'paid', width: 10 },
    ];

    worksheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
    worksheet.getRow(1).fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FF3B82F6' },
    };
    worksheet.getRow(1).alignment = { vertical: 'middle', horizontal: 'center' };

    let totalBase = 0;
    let totalDiscount = 0;
    let totalBilled = 0;

    orders.forEach((order) => {
      // ⚠️ `Order.address` est une colonne Json qui contient une CHAÎNE JSON
      // (l'app et le backoffice envoient `JSON.stringify(...)`). Sans ce parse,
      // `addr.address` valait toujours undefined → toute la colonne Destination
      // affichait « N/A ».
      const addr = this.parseOrderAddress(order.address);
      const destination =
        [addr.address, addr.note].filter(Boolean).join(' — ') ||
        addr.title ||
        [addr.street, addr.city].filter(Boolean).join(', ') ||
        'N/A';
      const clientName =
        [order.customer?.first_name, order.customer?.last_name].filter(Boolean).join(' ') || 'N/A';
      const base = order.delivery_fee_base ?? 0;
      const discount = order.delivery_discount ?? 0;
      const billed = order.delivery_fee ?? 0;

      worksheet.addRow({
        date: format(new Date(order.created_at), 'dd/MM/yyyy HH:mm', { locale: fr }),
        reference: order.reference,
        fee_base: base,
        fee_discount: discount,
        fee_billed: billed,
        restaurant: order.restaurant?.name || 'N/A',
        destination,
        client: clientName,
        phone: order.customer?.phone || 'N/A',
        // Statut de la COMMANDE, pas de la fiche de livraison interne : quand
        // Turbo livre, la Delivery interne reste PENDING à vie alors que la
        // commande est terminée — la colonne semblait pleine de non-livrées.
        delivery_status:
          order.status === OrderStatus.COMPLETED
            ? 'Terminée'
            : order.status === OrderStatus.COLLECTED
              ? 'Livrée (encaissement à confirmer)'
              : order.status,
        // « Livré le » : la Delivery interne n'existe pas quand Turbo livre en
        // direct → repli sur les horodatages de la commande (collectée/terminée),
        // sinon la colonne restait systématiquement vide.
        delivered_at: (() => {
          const d =
            order.delivery?.delivered_at ?? order.collected_at ?? order.completed_at;
          return d ? format(new Date(d), 'dd/MM/yyyy HH:mm', { locale: fr }) : '';
        })(),
        source: libelleSource(order),
        paid: order.paied ? 'Oui' : 'Non',
      });

      totalBase += base;
      totalDiscount += discount;
      totalBilled += billed;
    });

    ['fee_base', 'fee_discount', 'fee_billed'].forEach((col) => {
      const column = worksheet.getColumn(col);
      column.numFmt = '#,##0';
      column.alignment = { horizontal: 'right' };
    });

    const totalRow = worksheet.addRow({
      date: '',
      reference: 'TOTAL',
      fee_base: totalBase,
      fee_discount: totalDiscount,
      fee_billed: totalBilled,
      restaurant: '',
      destination: '',
      client: '',
      phone: '',
      delivery_status: '',
      delivered_at: '',
      source: '',
      paid: '',
    });
    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE5E7EB' },
    };

    worksheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        };
      });
    });
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > 1 && rowNumber < worksheet.rowCount && rowNumber % 2 === 0) {
        row.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: 'FFF9FAFB' },
        };
      }
    });

    const buffer = await workbook.xlsx.writeBuffer();
    return {
      buffer,
      filename: `livraisons-turbo-${new Date().toISOString().split('T')[0]}.xlsx`,
    };
  }


  /**
   * Export Excel pivot : Date × Restaurants → nb livraisons
   */
  async exportDeliveryPivotToExcel(filters: QueryOrderDto) {
    const { restaurantId, startDate, endDate, status } = filters;

    const where: Prisma.OrderWhereInput = {
      entity_status: { not: EntityStatus.DELETED },
      type: OrderType.DELIVERY,
    };

    if (restaurantId) {
      where.restaurant_id = restaurantId;
    }

    if (status) {
      where.status = status;
    }

    if (startDate && endDate) {
      where.created_at = {
        gte: startDate,
        lte: new Date(new Date(endDate).setHours(23, 59, 59, 999)),
      };
    }

    // Filtre « source » : prime sur `auto` (canal-commande.rules.ts).
    if (filters.source) {
      ajouterAuEt(where, conditionsFiltreSource(filters.source, { avecBrouillons: false }));
    } else if (filters.auto === undefined) {
      where.OR = [
        { auto: false },
        {
          AND: [
            { auto: true },
            { status: { not: OrderStatus.PENDING } },
          ],
        },
      ];
    } else if (filters.auto === true) {
      where.auto = true;
      where.status = { not: OrderStatus.PENDING };
    } else if (filters.auto === false) {
      where.auto = false;
    }

    const orders = await this.prisma.order.findMany({
      where,
      select: {
        created_at: true,
        restaurant: { select: { id: true, name: true } },
      },
      orderBy: { created_at: 'asc' },
    });

    // Collecter tous les restaurants uniques (triés par nom)
    const restaurantMap = new Map<string, string>();
    orders.forEach((o) => restaurantMap.set(o.restaurant.id, o.restaurant.name));
    const restaurants = Array.from(restaurantMap.entries()).sort((a, b) =>
      a[1].localeCompare(b[1]),
    );

    // Pivoter : date → { restaurantId → count }
    const pivotMap = new Map<string, Map<string, number>>();
    orders.forEach((o) => {
      const dateKey = format(new Date(o.created_at), 'dd/MM/yyyy');
      if (!pivotMap.has(dateKey)) pivotMap.set(dateKey, new Map());
      const dayMap = pivotMap.get(dateKey)!;
      dayMap.set(o.restaurant.id, (dayMap.get(o.restaurant.id) || 0) + 1);
    });

    // Générer le fichier Excel
    const workbook = new ExcelJS.Workbook();
    const worksheet = workbook.addWorksheet('Livraisons par restaurant');

    // Colonnes dynamiques
    worksheet.columns = [
      { header: 'Date', key: 'date', width: 14 },
      ...restaurants.map(([id, name]) => ({
        header: name,
        key: id,
        width: Math.max(name.length + 2, 12),
      })),
      { header: 'TOTAL', key: 'total', width: 12 },
    ];

    // Style de l'en-tête
    const headerRow = worksheet.getRow(1);
    headerRow.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    headerRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFF17922' },
    };
    headerRow.alignment = { vertical: 'middle', horizontal: 'center' };

    // Totaux par restaurant (pour la ligne de total en bas)
    const restaurantTotals = new Map<string, number>();
    let grandTotal = 0;

    // Données - une ligne par date
    const sortedDates = Array.from(pivotMap.keys());
    sortedDates.forEach((dateKey) => {
      const dayMap = pivotMap.get(dateKey)!;
      const rowData: Record<string, any> = { date: dateKey };
      let dayTotal = 0;

      restaurants.forEach(([id]) => {
        const count = dayMap.get(id) || 0;
        rowData[id] = count;
        dayTotal += count;
        restaurantTotals.set(id, (restaurantTotals.get(id) || 0) + count);
      });

      rowData.total = dayTotal;
      grandTotal += dayTotal;
      worksheet.addRow(rowData);
    });

    // Ligne de totaux
    const totalRowData: Record<string, any> = { date: 'TOTAL' };
    restaurants.forEach(([id]) => {
      totalRowData[id] = restaurantTotals.get(id) || 0;
    });
    totalRowData.total = grandTotal;
    const totalRow = worksheet.addRow(totalRowData);

    totalRow.font = { bold: true };
    totalRow.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: 'FFE5E7EB' },
    };

    // Alignement des colonnes numériques
    restaurants.forEach(([id]) => {
      worksheet.getColumn(id).alignment = { horizontal: 'center' };
      worksheet.getColumn(id).numFmt = '#,##0';
    });
    worksheet.getColumn('total').alignment = { horizontal: 'center' };
    worksheet.getColumn('total').numFmt = '#,##0';

    // Bordures
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      row.eachCell({ includeEmpty: true }, (cell) => {
        cell.border = {
          top: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          left: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          bottom: { style: 'thin', color: { argb: 'FFD1D5DB' } },
          right: { style: 'thin', color: { argb: 'FFD1D5DB' } },
        };
      });
    });

    // Alternance de couleurs
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      if (rowNumber > 1 && rowNumber < worksheet.rowCount) {
        if (rowNumber % 2 === 0) {
          row.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: 'FFF9FAFB' },
          };
        }
      }
    });

    const buffer = await workbook.xlsx.writeBuffer();

    return {
      buffer,
      filename: `livraisons-par-restaurant-${new Date().toISOString().split('T')[0]}.xlsx`,
    };
  }

  /**
   * Canal des offres d'un aperçu des frais (`canalDeLApercu`) : l'application
   * pour un client ou un invité, le centre d'appels pour le personnel.
   *
   * La commande n'est lue que pour le personnel qui en MODIFIE une : ses
   * offres restent celles du canal où elle est née. Commande introuvable :
   * traitée comme une nouvelle commande du personnel.
   */
  private async canalDeLApercu(principal?: Customer | User, orderId?: string): Promise<CanalOffre> {
    const personnel = !!principal && 'role' in principal;
    const commande =
      personnel && orderId
        ? await this.prisma.order.findUnique({
            where: { id: orderId },
            select: { channel: true, auto: true },
          })
        : null;
    return canalDeLApercu(principal, commande);
  }

  // Obtenir les frais de livraison, API utilisée avant de passer la commande
  /**
   * Tout ce qu'il faut pour la page qui fait vérifier son adresse au client
   * avant de payer : le restaurant RÉELLEMENT retenu, les frais, et le trajet.
   *
   * Le calcul du restaurant vit ici depuis toujours, mais restait invisible :
   * l'application ne connaissait pas son point de départ et ne pouvait donc
   * rien montrer. C'est le serveur qui tranche, c'est donc à lui de dire
   * d'où part la course.
   */
  async obtenirItineraireLivraison(body: FraisLivraisonDto, principal?: Customer | User) {
    const restaurant = await this.orderHelper.getClosestRestaurant({
      restaurant_id: body.restaurant_id,
      address: JSON.stringify({ latitude: body.lat, longitude: body.long }),
    });

    const frais = await this.deliveryFeeHelper.calculeFraisLivraison({
      lat: body.lat,
      long: body.long,
      restaurant,
      channel: await this.canalDeLApercu(principal, body.order_id),
      orderAmount: body.order_amount ?? 0,
      customerId: clientDeLApercu(principal, body.customer_id),
      dishIds: body.dish_ids,
    });

    // Le trajet n'est pas indispensable : sans lui la page montre quand même
    // les deux points et les frais. On ne fait donc jamais échouer l'appel.
    let itineraire: {
      coordinates: { latitude: number; longitude: number }[];
      distanceMeters: number;
      durationSeconds: number;
    } | null = null;

    if (
      typeof restaurant?.latitude === 'number' &&
      typeof restaurant?.longitude === 'number'
    ) {
      const trajet = await this.mapsService.trajetSansTrafic({
        originLat: restaurant.latitude,
        originLng: restaurant.longitude,
        destLat: body.lat,
        destLng: body.long,
      });
      if (trajet) {
        itineraire = {
          coordinates: trajet.coordinates,
          distanceMeters: trajet.totalDistanceMeters,
          durationSeconds: trajet.totalDurationSeconds,
        };
      }
    }

    return {
      restaurant: restaurant
        ? {
            id: restaurant.id,
            name: restaurant.name,
            latitude: restaurant.latitude,
            longitude: restaurant.longitude,
          }
        : null,
      frais,
      itineraire,
    };
  }

  async obtenirFraisLivraison(body: FraisLivraisonDto, principal?: Customer | User): Promise<{
    montant: number;
    zone: string;
    distance: number;
    service: DeliveryService;
    zone_id: string | null;
  }> {
    // Récupérer le restaurant le plus proche
    const restaurant = await this.orderHelper.getClosestRestaurant({
      restaurant_id: body.restaurant_id,
      address: JSON.stringify({ latitude: body.lat, longitude: body.long }),
    });

    return await this.deliveryFeeHelper.calculeFraisLivraison({
      lat: body.lat,
      long: body.long,
      restaurant,
      channel: await this.canalDeLApercu(principal, body.order_id),
      orderAmount: body.order_amount ?? 0,
      customerId: clientDeLApercu(principal, body.customer_id),
      dishIds: body.dish_ids,
    });
  }

  /**
   * La livraison est-elle ouverte aux commandes des clients (application et
   * site) ? Même réglage que le refus de `createv2`
   * (`delivery.app_disabled`, sa date de fin et son message).
   *
   * Sans cette lecture publique, le client ne découvrait la coupure qu'au
   * moment de payer, après avoir cherché son adresse et vu des frais. Le
   * refus de `createv2` reste la vraie garantie.
   */
  async obtenirDisponibiliteLivraison(): Promise<{ disponible: boolean; message: string | null }> {
    const blocage = await this.deliveryFeeHelper.isAppDeliveryDisabled();
    return blocage.disabled
      ? { disponible: false, message: blocage.message }
      : { disponible: true, message: null };
  }

  /**
   * Taux des frais de service et grille des frais de livraison, publics, pour
   * que le site les montre AVANT la création de la commande.
   *
   * Lecture seule, par les mêmes fonctions que `createv2` (taux) et que le
   * calcul des frais (grille) : aucune divergence entre l'affichage et le
   * débit. La mise en forme et ce qui est publié sont réglés par
   * `conditions-commande.rules.ts`.
   */
  async obtenirConditionsCommande(): Promise<ConditionsCommande> {
    const [taux, livraison, coupureLivraison] = await Promise.all([
      this.orderHelperV2.getTaxRate(),
      this.deliveryFeeHelper.load(),
      this.deliveryFeeHelper.isAppDeliveryDisabled(),
    ]);
    // Types, paiement et parcours (26/11), application et site, coupure
    // temporaire de la livraison comprise : mêmes lectures que le contrôle de
    // `createv2`, pour ne jamais proposer ce que la création refuserait.
    // Chaque canal a son paramétrage : le site lit `types` et `reception`,
    // l'application `appli.types` et `appli.reception`.
    const [site, appli] = await Promise.all([
      this.orderHelperV2.reglagesCommande(coupureLivraison, 'WEB'),
      this.orderHelperV2.reglagesCommande(coupureLivraison, 'APP'),
    ]);
    return conditionsCommandePubliques({
      tauxFraisService: taux,
      grille: livraison.grid,
      zonesLivreurActives: livraison.turboZonesEnabled,
      site,
      appli,
    });
  }
}
