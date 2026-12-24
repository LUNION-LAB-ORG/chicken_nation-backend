import { PAS_PANIER_ANNULE_PAR_CLIENT_WHERE } from './annulation-client.rules';
import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
  ForbiddenException,
  Logger,
} from '@nestjs/common';
import { estBloque, MESSAGE_COMMANDE_CLIENT_BLOQUE } from 'src/modules/customer/client-bloque.rules';
import { CreateOrderDto } from 'src/modules/order/dto/create-order.dto';
import { assertDishesAvailableNow, assertOrderTypeAllowed } from 'src/common/utils/dish-availability.util';
import { DishOptionService } from 'src/modules/menu/services/dish-option.service';
import {
  OrderStatus,
  OrderType,
  PaiementStatus,
  EntityStatus,
  Dish,
  Address,
  SupplementCategory,
  Order,
  LoyaltyLevel,
  DeliveryService,
  PaymentMethod,
} from '@prisma/client';
import { PrismaService } from 'src/database/services/prisma.service';
import { SettingsService } from 'src/modules/settings/settings.service';
import { QueryOrderDto } from '../dto/query-order.dto';
import { GenerateDataService } from 'src/common/services/generate-data.service';
import { PaiementsService } from 'src/modules/paiements/services/paiements.service';
import { LoyaltyService } from 'src/modules/fidelity/services/loyalty.service';
import { PromotionService } from 'src/modules/fidelity/services/promotion.service';
import { RestaurantService } from 'src/modules/restaurant/services/restaurant.service';
import { addDays, addHours, addMinutes, addSeconds } from 'date-fns';
import { PromotionErrorKeys } from 'src/modules/fidelity/enums/promotion-error-keys.enum';
import { JsonValue } from '@prisma/client/runtime/library';
import { TurboService } from 'src/turbo/services/turbo.service';
import { VoucherService } from 'src/modules/voucher/voucher.service';
import { nomSurLaCommande } from './nom-client.helper';
import {
  CLE_REMBOURSEMENT_ANNULATION,
  bonSiRemboursementEchoue,
  modeRemboursementLu,
  rembourseALAnnulation,
} from 'src/modules/paiements/helpers/remboursement-annulation.rules';
import { MapsService } from 'src/modules/maps/maps.service';
import { choisirRestaurant } from './acheminement.rules';
import {
  AUCUNE_REMISE_FIDELITE,
  calculerRemiseFidelite,
  RemiseFidelite,
} from 'src/modules/fidelity/helpers/points-commande.rules';
import { PAS_A_CONFIRMER_WHERE } from './paiement-livraison.rules';

@Injectable()
export class OrderHelper {
  private readonly logger = new Logger(OrderHelper.name);

  constructor(
    private prisma: PrismaService,
    private settingsService: SettingsService,
    private generateDataService: GenerateDataService,
    private paiementService: PaiementsService,
    private loyaltyService: LoyaltyService,
    private promotionService: PromotionService,
    private restaurantService: RestaurantService,
    private readonly turboService: TurboService,
    private readonly maps: MapsService,
    private readonly voucherService: VoucherService,
    private readonly dishOptionService: DishOptionService,
  ) {}

  /**
   * Le restaurant est-il ouvert à cet instant ?
   *
   * Exposé pour les contrôles a posteriori : `OrderService` en a besoin pour ne
   * pas reprocher à une commande d'avoir évité un restaurant fermé, et injecter
   * `RestaurantService` directement dans le service toucherait au graphe de
   * modules pour une seule ligne.
   */
  estOuvert(schedule: unknown): boolean {
    return this.restaurantService.isRestaurantOpen(schedule as never);
  }

  private async getTaxRate(): Promise<number> {
    const val = await this.settingsService.getOrEnv('order_tax_rate', 'ORDER_TAX_RATE', '0.05');
    return Number(val);
  }

  private async getBaseDeliveryFee(): Promise<number> {
    const val = await this.settingsService.getOrEnv('base_delivery_fee', 'BASE_DELIVERY_FEE', '1000');
    return Number(val);
  }

  // Récupérer les données du client
  async resolveCustomerData(orderData: CreateOrderDto) {
    // Si un customer_id est fourni, utiliser ce client
    if (orderData.customer_id) {
      const customer = await this.prisma.customer.findFirst({
        where: {
          id: orderData.customer_id,
          entity_status: { not: EntityStatus.DELETED },
        },
      });
      if (!customer) {
        throw new BadRequestException('Client introuvable');
      }
      // Client bloqué (24/12) : plus aucune commande, même par le call center.
      if (estBloque(customer)) {
        throw new ForbiddenException(MESSAGE_COMMANDE_CLIENT_BLOQUE);
      }

      const telephone = orderData.phone || customer.phone;
      return {
        customer_id: customer.id,
        loyalty_level: customer.loyalty_level ?? undefined,
        // Lu par le contrôle des plats réservés (audience ETUDIANT).
        profile_type: customer.profile_type,
        total_points: customer.total_points ?? 0,
        // Jamais « null null » pour un client sans nom (cf. nom-client.helper.ts).
        fullname: nomSurLaCommande(orderData.fullname, customer, telephone),
        phone: telephone,
        email: orderData.email || customer.email,
      };
    }
    throw new BadRequestException('Aucun client sélectionné');
  }

  // Récupérer le restaurant le plus proche
  async getNearestRestaurant(address: string) {
    // 1. Récupération de l'adresse
    const addressData = await this.validateAddress(address ?? '');
    // 2. Récupération des restaurants actifs
    const restaurants = await this.prisma.restaurant.findMany({
      where: {
        entity_status: EntityStatus.ACTIVE,
      },
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        schedule: true,
        apikey: true,
      },
    });

    if (!restaurants.length) {
      throw new BadRequestException('Aucun restaurant disponible');
    }
    /*
      3. OUVERTS D'ABORD, puis le choix. Le code prenait le plus proche, PUIS
      refusait la commande s'il était fermé, au lieu de passer au suivant : un
      client pouvait se voir refuser une commande alors qu'un autre restaurant
      ouvert l'attendait à trois kilomètres.
    */
    const ouverts = restaurants.filter((r) =>
      this.restaurantService.isRestaurantOpen(JSON.parse(r.schedule?.toString() ?? '[]')),
    );
    if (ouverts.length === 0) {
      throw new BadRequestException('Aucun restaurant ouvert pour le moment');
    }

    // 4. Le plus proche PAR LA ROUTE, pas à vol d'oiseau (cf. acheminement.rules).
    const adresse = { latitude: addressData.latitude, longitude: addressData.longitude };
    const choix = await choisirRestaurant(ouverts, adresse, (r) =>
      this.maps.distanceRoutiereMetres({
        originLat: r.latitude!,
        originLng: r.longitude!,
        destLat: adresse.latitude,
        destLng: adresse.longitude,
      }),
    );
    if (!choix) {
      throw new BadRequestException('Aucun restaurant disponible');
    }
    if (choix.renverse) {
      this.logger.log(
        `Acheminement par la route : ${choix.restaurant.name} retenu alors qu'un autre était plus proche à vol d'oiseau (${adresse.latitude},${adresse.longitude})`,
      );
    }
    return choix.restaurant;
  }

  // Récupérer le restaurant le plus proche
  async getClosestRestaurant({
    restaurant_id,
    address,
  }: {
    restaurant_id?: string;
    address?: string;
  }) {
    if (restaurant_id) {
      // Si le restaurant_id est fourni, récupérer le restaurant correspondant
      const restaurant = await this.prisma.restaurant.findFirst({
        where: {
          id: restaurant_id,
          entity_status: EntityStatus.ACTIVE,
        },
        select: {
          id: true,
          name: true,
          latitude: true,
          longitude: true,
          schedule: true,
          apikey: true,
        },
      });

      // Si le restaurant n'est pas trouvé, récupérer le restaurant le plus proche
      if (!restaurant) {
        throw new BadRequestException('Restaurant introuvable');
      }

      // Vérifier si le restaurant est ouvert
      const schedule = JSON.parse(restaurant.schedule?.toString() ?? '[]');
      if (!this.restaurantService.isRestaurantOpen(schedule)) {
        throw new BadRequestException('Le restaurant est fermé');
      }
      return restaurant;
    }
    return this.getNearestRestaurant(address ?? '');
  }

  // Récupérer les détails des plats
  async getDishesWithDetails(dishIds: string[]) {
    // Dédup : plusieurs lignes peuvent référencer le même plat (variantes,
    // ligne-cadeau). findMany est distinct → comparer aux ids UNIQUES.
    const uniqueDishIds = [...new Set(dishIds)];
    const dishes = await this.prisma.dish.findMany({
      where: {
        id: { in: uniqueDishIds },
        entity_status: EntityStatus.ACTIVE,
      },
    });

    if (dishes.length !== uniqueDishIds.length) {
      throw new BadRequestException(
        'Un ou plusieurs plats sont introuvables ou indisponibles',
      );
    }

    // Créneau horaire de disponibilité : blocage serveur (l'app ne fait que masquer)
    assertDishesAvailableNow(dishes);

    // ⚠️ PAS de verrou composable global : la règle est PAR LIGNE (« un plat
    // composable doit être composé »), appliquée dans calculateOrderDetails.
    // La prise de commande du backoffice ne sait pas encore composer : elle se
    // fera donc refuser tant qu'elle n'enverra pas les choix.

    return dishes;
  }

  /**
   * Vérifie que tous les plats sont bien vendus dans le restaurant choisi
   * (modèle exclusion : un plat est vendu partout SAUF s'il est exclu).
   */
  async assertDishesSoldInRestaurant(restaurantId: string, dishIds: string[]) {
    const uniqueDishIds = [...new Set(dishIds)];
    const sellableCount = await this.prisma.dish.count({
      where: {
        id: { in: uniqueDishIds },
        dish_excluded_restaurants: { none: { restaurant_id: restaurantId } },
      },
    });
    if (sellableCount !== uniqueDishIds.length) {
      throw new BadRequestException(
        "Un ou plusieurs plats de votre panier ne sont pas disponibles dans ce restaurant. Choisissez un autre restaurant ou retirez-les.",
      );
    }
  }

  // Valider l'adresse de livraison
  async validateAddress(address: string) {
    if (!address) {
      throw new BadRequestException(
        'Adresse de livraison invalide ou introuvable',
      );
    }
    return JSON.parse(address) as Address;
  }

  // ⚠️ Le bouchon `applyPromoCode` (qui renvoyait toujours 0 mais laissait
  // enregistrer et compter le code) a été retiré le 25/09 : la prise de
  // commande du personnel passe par OrderCouponService.

  // Calculer les détails de la commande
  async calculateOrderDetails(
    items: CreateOrderDto['items'],
    dishes: Dish[],
    options: { skipExclusionCheck?: boolean; orderType?: OrderType } = {},
  ) {
    // Mode de commande : plats compatibles avec le type choisi (sauf édition
    // d'une commande existante, où l'on ne re-bloque pas l'acquis).
    if (!options.skipExclusionCheck && options.orderType) {
      assertOrderTypeAllowed(dishes, options.orderType, 'plat');
    }

    let netAmount = 0;

    const orderItems: {
      dish_id: string;
      quantity: number;
      amount: number;
      dishPrice: number;
      supplementsPrice: number;
      /** Prix réellement dû par la ligne, figé à la commande. */
      lineTotal: number;
      /** Prix unitaire des seules options, isolé pour les remises ciblées. */
      optionsUnitPrice: number;
      /** Choix retenus par le client, figés à la commande. */
      options: {
        id: string;
        label: string;
        price_delta: number;
        group_name: string;
        supplement_id: string | null;
      }[];
      epice: boolean;
      supplements: {
        id: string;
        name: string;
        price: number;
        category: SupplementCategory;
      }[];
    }[] = [];

    for (const item of items) {
      const dish = dishes.find((d) => d.id === item.dish_id);

      if (!dish) {
        throw new BadRequestException(
          'Un ou plusieurs plats sont introuvables ou indisponibles',
        );
      }

      // Récupérer et valider les suppléments
      let supplementsTotal = 0;
      let supplementsData: {
        id: string;
        name: string;
        price: number;
        quantity: number;
        category: SupplementCategory;
      }[] = [];

      // Nouveau format avec quantité (prioritaire) : supplements: [{id, quantity}]
      // Ancien format sans quantité (rétro-compatible) : supplements_ids: [id]
      const hasNewFormat = item.supplements && item.supplements.length > 0;
      const hasOldFormat = item.supplements_ids && item.supplements_ids.length > 0;

      if (hasNewFormat || hasOldFormat) {
        // Construire la map id → quantité
        const supplementQuantityMap: Record<string, number> = {};
        let supplementIds: string[] = [];

        if (hasNewFormat) {
          // Nouveau format : {id, quantity}[]
          for (const supp of item.supplements!) {
            supplementQuantityMap[supp.id] = supp.quantity;
            supplementIds.push(supp.id);
          }
        } else {
          // Ancien format : string[] (chaque supplément = quantité 1)
          let supplement_items = item.supplements_ids!;
          if (typeof item.supplements_ids === 'string') {
            supplement_items = [item.supplements_ids as unknown as string];
          }
          for (const id of supplement_items) {
            supplementQuantityMap[id] = 1;
            supplementIds.push(id);
          }
        }

        const supplements = await this.prisma.supplement.findMany({
          where: {
            id: { in: supplementIds },
            available: true,
            // Modèle exclusion : supplément autorisé = NON exclu de ce plat.
            // En mode édition d'une commande existante, on saute ce filtre :
            // un supplément acheté légitimement avant d'être exclu doit pouvoir être conservé.
            ...(options.skipExclusionCheck
              ? {}
              : {
                  dish_excluded_supplements: {
                    none: {
                      dish_id: dish.id,
                    },
                  },
                }),
          },
        });

        if (supplements.length !== supplementIds.length) {
          throw new BadRequestException(
            'Un ou plusieurs suppléments sont invalides pour ce plat',
          );
        }

        // Mode de commande : suppléments compatibles avec le type choisi
        if (!options.skipExclusionCheck && options.orderType) {
          assertOrderTypeAllowed(supplements, options.orderType, 'supplément');
        }

        supplementsData = supplements.map((s) => ({
          id: s.id,
          name: s.name,
          price: s.price,
          quantity: supplementQuantityMap[s.id] ?? 1,
          category: s.category,
        }));

        // Calculer le prix des suppléments : prix × quantité de chaque supplément
        supplementsTotal = supplementsData.reduce(
          (sum, s) => sum + s.price * s.quantity,
          0,
        );
      }

      // MENUS COMPOSABLES : choix retenus, dont le prix vient de la BASE et
      // jamais de ce que l'appelant annonce. Les bornes du plat sont vérifiées
      // au passage : une sauce et une seule, format obligatoire.
      //
      // Un plat ordinaire ne déclenche AUCUNE requête : ce chemin est neutre
      // tant que le catalogue n'a pas de menu composable.
      const { total: optionsUnitaire, items: optionsRetenues } =
        dish.composable || (item.option_item_ids?.length ?? 0) > 0
          ? await this.dishOptionService.resoudreSelection(
              dish.id,
              item.option_item_ids ?? [],
              undefined,
              options?.skipExclusionCheck === true,
            )
          : { total: 0, items: [] };

      // Calculer le prix du plat
      const itemPrice =
        dish.is_promotion && dish.promotion_price !== null
          ? dish.promotion_price
          : dish.price;

      // On calcul le prix du plat sans les suppléments, puis on ajoute le prix des suppléments (QuantitéArticle * PrixArticle + PrixSupplément)
      // Plus tard on devrait faire (QuantitéArticle * (PrixArticle + PrixSupplément)) ou (QuantitéArticle*PrixArticle + QuantitéSupplément*PrixSupplément)
      let itemAmount = itemPrice * item.quantity; // prix un item (article+supplement) mais ici c'est le prix du plat sans les suppléments

      // Les options appartiennent à CHAQUE exemplaire : elles suivent la
      // quantité, contrairement aux suppléments qui portent la leur.
      const optionsTotal = optionsUnitaire * item.quantity;

      const lineTotal = itemAmount + optionsTotal + supplementsTotal; // prix total d'un item

      netAmount += lineTotal;

      orderItems.push({
        dish_id: item.dish_id,
        quantity: item.quantity,
        amount: itemPrice,
        dishPrice: itemPrice,
        optionsUnitPrice: optionsUnitaire,
        supplementsPrice: optionsTotal + supplementsTotal,
        // Ce que la ligne a RÉELLEMENT coûté, figé à la commande : le catalogue
        // peut changer de prix ensuite sans réécrire l'historique.
        lineTotal,
        options: optionsRetenues,
        epice: item.epice,
        supplements: supplementsData,
      });
    }

    // Montant Total des suppléments (prix × quantité de chaque supplément)
    const totalSupplements = orderItems.reduce(
      (sum, item) => sum + item.supplementsPrice,
      0,
    );

    // Calculer le montant total des plats
    const totalDishes = orderItems.reduce(
      (sum, item) => sum + item.dishPrice * item.quantity,
      0,
    );

    // Assiette des remises : plats ET options, suppléments à la carte exclus.
    // Elle doit correspondre EXACTEMENT au prix unitaire transmis aux moteurs
    // de promotion, sinon le seuil de panier minimum se juge sur un montant et
    // la remise se calcule sur un autre.
    const totalDishesEtOptions = orderItems.reduce(
      (sum, item) => sum + (item.dishPrice + (item.optionsUnitPrice ?? 0)) * item.quantity,
      0,
    );

    return { orderItems, netAmount, totalDishes, totalDishesEtOptions, totalSupplements };
  }

  /**
  * Calcule les frais de service : 1% du sous-total, 
  * arrondi par défaut (vers le bas) au multiple de 50 le plus proche.
  * Exemples : 
  * - 4900 -> 1% = 49 -> 0 FCFA
  * - 5500 -> 1% = 55 -> 50 FCFA
  * - 12000 -> 1% = 120 -> 100 FCFA
  * - 15000 -> 1% = 150 -> 150 FCFA
  */
  async calculateTax(subTotal: number): Promise<number> {
    if (!subTotal || subTotal <= 0) return 0;

    // 1. Calculer 1% du sous-total
    const baseFee = subTotal * 0.01;

    // 2. Arrondir par défaut (Math.floor) au multiple de 50
    // On divise par 50, on arrondit vers le bas, puis on remultiplie par 50.
    const roundedFee = Math.floor(baseFee / 50) * 50;

    // 💡 Astuce : Si tu veux forcer un minimum de 50 FCFA (pour éviter que ce soit gratuit 
    // sur les petites commandes de moins de 5000 FCFA), tu peux décommenter ceci :
    return Math.max(50, roundedFee);
  }

  // ⚠️ Le calcul des frais de livraison vit désormais dans DeliveryFeeHelper
  // (source de vérité unique) — OrderService l'appelle directement.

  /**
   * Calculer le temps estimé
   * Formats supportés: "1j", "30m", "45m", "2h30m", "60s", "1h", "2h15m30s", "1j2h30m15s"
   * Supporte aussi les formats alternatifs: "2 hours 30 minutes", "1 day", etc.
   * @param estimated_time - Temps estimé au format string
   * @param referenceDate - Date de référence (optionnel, par défaut maintenant)
   * @returns Date - Date estimée ou undefined si le format est invalide
   */
  calculateEstimatedTime(
    estimated_time: string,
    referenceDate: Date = new Date(),
  ): Date | undefined {
    if (!estimated_time || typeof estimated_time !== 'string') {
      return undefined;
    }

    // Nettoyer et normaliser la chaîne d'entrée
    let timeStr = estimated_time.trim().toLowerCase();

    // Normaliser les formats alternatifs en français/anglais vers le format court
    timeStr = this.normalizeTimeString(timeStr);

    let resultDate = new Date(referenceDate);

    try {
      // Pattern unique pour capturer TOUTES les unités de temps
      // Ordre d'évaluation: jours -> heures -> minutes -> secondes
      const timeUnits = [
        { pattern: /(\d+)j(?:ours?)?/g, unit: 'days' }, // 1j, 2j, 1jour, 2jours
        { pattern: /(\d+)h(?:eures?)?(?!\d)/g, unit: 'hours' }, // 1h, 2h, 1heure, 2heures (pas suivi de chiffres)
        { pattern: /(\d+)m(?:inutes?)?(?!s)/g, unit: 'minutes' }, // 1m, 30m, 1minute, 30minutes (pas suivi de 's')
        { pattern: /(\d+)s(?:econdes?)?/g, unit: 'seconds' }, // 1s, 60s, 1seconde, 60secondes
      ];

      // Traitement spécial pour les formats "2h30m" (heures+minutes collées)
      const hoursMinutesPattern = /(\d+)h(\d+)m/g;
      let hoursMinutesMatch;

      while ((hoursMinutesMatch = hoursMinutesPattern.exec(timeStr)) !== null) {
        const hours = parseInt(hoursMinutesMatch[1], 10);
        const minutes = parseInt(hoursMinutesMatch[2], 10);

        resultDate = addHours(resultDate, hours);
        resultDate = addMinutes(resultDate, minutes);

        // Supprimer la partie traitée pour éviter les doublons
        timeStr = timeStr.replace(hoursMinutesMatch[0], '');
      }

      // Traiter chaque unité de temps
      for (const { pattern, unit } of timeUnits) {
        pattern.lastIndex = 0; // Reset regex global flag
        let match;

        while ((match = pattern.exec(timeStr)) !== null) {
          const value = parseInt(match[1], 10);

          if (isNaN(value) || value < 0) continue;

          switch (unit) {
            case 'days':
              resultDate = addDays(resultDate, value);
              break;
            case 'hours':
              resultDate = addHours(resultDate, value);
              break;
            case 'minutes':
              resultDate = addMinutes(resultDate, value);
              break;
            case 'seconds':
              resultDate = addSeconds(resultDate, value);
              break;
          }
        }
      }

      return resultDate;
    } catch (error) {
      console.warn(
        'Erreur lors du parsing du temps estimé:',
        estimated_time,
        error,
      );
      return undefined;
    }
  }

  /**
   * Normalise les différents formats de temps vers le format court
   * @private
   */
  private normalizeTimeString(timeStr: string): string {
    return (
      timeStr
        // Formats en français
        .replace(/(\d+)\s*jours?/g, '$1j')
        .replace(/(\d+)\s*heures?/g, '$1h')
        .replace(/(\d+)\s*minutes?/g, '$1m')
        .replace(/(\d+)\s*secondes?/g, '$1s')

        // Formats en anglais
        .replace(/(\d+)\s*days?/g, '$1j')
        .replace(/(\d+)\s*hours?/g, '$1h')
        .replace(/(\d+)\s*mins?/g, '$1m')
        .replace(/(\d+)\s*minutes?/g, '$1m')
        .replace(/(\d+)\s*secs?/g, '$1s')
        .replace(/(\d+)\s*seconds?/g, '$1s')

        // Formats avec 'and' ou 'et'
        .replace(/\s+(and|et)\s+/g, '')

        // Nettoyer les espaces multiples
        .replace(/\s+/g, ' ')
        .trim()
    );
  }


  // Vérifier la transition d'état
  /**
   * Combien de temps AVANT l'heure souhaitée la préparation peut commencer.
   */
  private static readonly AVANCE_PREPARATION_MS = 60 * 60 * 1000;

  /**
   * Moment souhaité par le client, reconstitué depuis `date` et `time`.
   *
   * `date` est une date seule (`@db.Date`, donc minuit UTC du jour) et `time`
   * une chaîne « HH:MM ». La Côte d'Ivoire vit à UTC+0 toute l'année, sans
   * heure d'été : l'heure stockée est donc l'heure de l'horloge murale, et les
   * deux se recollent sans conversion.
   *
   * ⚠️ Renvoie `null` à la moindre incertitude. Ce moment sert à INTERDIRE une
   * action : mal le lire reviendrait à bloquer une cuisine sur une donnée
   * qu'on n'a pas comprise. Dans le doute, on n'empêche rien.
   */
  momentSouhaite(date: Date | null | undefined, time: string | null | undefined): Date | null {
    if (!date || !time) return null;

    const jour = new Date(date);
    if (Number.isNaN(jour.getTime())) return null;

    const correspondance = /^(\d{1,2})[:hH](\d{2})/.exec(time.trim());
    if (!correspondance) return null;

    const heures = Number(correspondance[1]);
    const minutes = Number(correspondance[2]);
    if (!(heures >= 0 && heures <= 23) || !(minutes >= 0 && minutes <= 59)) return null;

    const moment = new Date(jour);
    moment.setUTCHours(heures, minutes, 0, 0);
    return Number.isNaN(moment.getTime()) ? null : moment;
  }

  /**
   * On ne prépare pas un plat des heures avant l'heure convenue.
   *
   * Sans cette borne, une commande demandée pour 20 h pouvait partir en
   * préparation à 14 h : le plat attend, refroidit, et le client le reçoit
   * moins bon que s'il avait été fait au bon moment.
   *
   * Ne borne QUE le passage en préparation. Accepter une commande reste
   * possible à tout instant — c'est un accusé de réception, pas un travail de
   * cuisine — et l'annulation n'est jamais entravée.
   *
   * ⚠️ Cette règle peut EMPÊCHER de travailler : elle ne s'applique donc que
   * lorsque le moment souhaité est lisible ET encore à venir. Date absente,
   * heure illisible, moment déjà passé : on laisse faire.
   */
  assertPreparationAutorisee(
    order: { date?: Date | null; time?: string | null; reference?: string },
    newStatus: OrderStatus,
    options?: { ignorerAvance?: boolean },
  ) {
    if (options?.ignorerAvance) return;
    if (newStatus !== OrderStatus.IN_PROGRESS) return;

    const moment = this.momentSouhaite(order?.date, order?.time);
    if (!moment) return;

    const ouverture = moment.getTime() - OrderHelper.AVANCE_PREPARATION_MS;
    if (Date.now() >= ouverture) return;

    const lisible = (d: Date) =>
      `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')} à ` +
      `${String(d.getUTCHours()).padStart(2, '0')}h${String(d.getUTCMinutes()).padStart(2, '0')}`;

    throw new ConflictException(
      `Cette commande est prévue pour le ${lisible(moment)}. ` +
        `La préparation pourra commencer à partir de ${lisible(new Date(ouverture))}.`,
    );
  }

  validateStatusTransition(
    orderType: OrderType,
    currentStatus: OrderStatus,
    newStatus: OrderStatus,
    options?: { allowCancelFromAnyStatus?: boolean; sauterEtapes?: boolean },
  ) {
    /**
     * Une commande annulée est close, pour tout le monde, administrateur
     * compris. L'annulation a déjà rendu ce que la commande avait consommé :
     * bon recrédité, code promo décompté, paiement remboursé ou converti en
     * bon. La faire repartir donnerait la réduction une seconde fois ; l'annuler
     * de nouveau rejouerait le remboursement. Il faut créer une autre commande.
     *
     * Rien ne l'empêchait avant : une commande annulée n'a pas de rang dans les
     * séquences plus bas (-1), si bien que PENDING, puis toute la suite, et
     * même COMPLETED, passaient le contrôle.
     */
    if (currentStatus === OrderStatus.CANCELLED) {
      throw new ConflictException(
        newStatus === OrderStatus.CANCELLED
          ? 'Cette commande est déjà annulée.'
          : 'Une commande annulée ne peut pas reprendre. Créez une nouvelle commande.',
      );
    }

    // Cas spécial : annulation.
    // - Règle standard (rôles non-admin + clients) : uniquement depuis PENDING ou ACCEPTED.
    // - ADMIN (`allowCancelFromAnyStatus`) : peut annuler QUEL QUE SOIT l'état.
    if (newStatus === OrderStatus.CANCELLED) {
      if (options?.allowCancelFromAnyStatus) {
        return;
      }
      if (
        ![
          OrderStatus.PENDING as string,
          OrderStatus.ACCEPTED as string,
        ].includes(currentStatus)
      ) {
        throw new ConflictException(
          'Une commande ne peut être annulée que si elle est en attente ou acceptée',
        );
      }
      return;
    }

    // Définir la séquence logique des états pour les commanes à livrer
    const stateSequence: OrderStatus[] = [
      OrderStatus.PENDING,
      OrderStatus.ACCEPTED,
      OrderStatus.IN_PROGRESS,
      OrderStatus.READY,
      OrderStatus.PICKED_UP, // Pour livraison
      OrderStatus.COLLECTED, // Pour retrait
      OrderStatus.COMPLETED, // Quand le livreur récupère l'argent
    ];

    // Définir la séquence logique des états pour les commanes à emporter ou à table
    const stateSequence2: OrderStatus[] = [
      OrderStatus.PENDING,
      OrderStatus.ACCEPTED,
      OrderStatus.IN_PROGRESS,
      OrderStatus.READY,
      OrderStatus.COLLECTED, // Pour retrait
      OrderStatus.COMPLETED, // Quand le livreur récupère l'argent
    ];

    let currentIndex: number;
    let newIndex: number;
    if (orderType === OrderType.DELIVERY) {
      currentIndex = stateSequence.indexOf(currentStatus);
      newIndex = stateSequence.indexOf(newStatus);
    } else {
      currentIndex = stateSequence2.indexOf(currentStatus);
      newIndex = stateSequence2.indexOf(newStatus);
    }

    // Vérifier que le nouvel état est bien dans la séquence
    if (newIndex === -1) {
      throw new BadRequestException(`État invalide: ${newStatus}`);
    }

    // Vérifier que le nouvel état est bien après l'état actuel
    if (newIndex < currentIndex) {
      throw new ConflictException(
        'Une commande ne peut pas revenir à un état antérieur',
      );
    }

    // Vérifier que l'on ne saute pas d'étapes (sauf pour COMPLETED qui peut être atteint depuis plusieurs états)
    if (!options?.sauterEtapes && newStatus !== OrderStatus.COMPLETED && newIndex > currentIndex + 1) {
      throw new ConflictException(
        'Impossible de sauter des étapes dans le processus de commande',
      );
    }
  }

  // Gérer les actions spécifiques en fonction de l'état
  async handleStatusSpecificActions(
    order: Order,
    newStatus: OrderStatus,
    meta?: any,
  ) {
    switch (newStatus) {
      case OrderStatus.ACCEPTED:
        // Planifier la préparation
        break;

      case OrderStatus.READY:
        if (meta?.deliveryDriverId) {
          // Assigner un livreur
          // await this.deliveryService.assignDriver(orderId, meta.deliveryDriverId);
        }
        break;

      case OrderStatus.PICKED_UP:
        // Démarrer le suivi de livraison
        // await this.deliveryService.startDeliveryTracking(orderId);
        break;

      case OrderStatus.COLLECTED:
        break;

      case OrderStatus.COMPLETED:
        if (!order.paied) {
          throw new BadRequestException("La commande n'a pas été payée");
        }
        break;

      case OrderStatus.CANCELLED:
        const paiement = await this.prisma.paiement.findFirst({
          where: {
            order_id: order.id,
            status: PaiementStatus.SUCCESS,
          },
        });
        if (paiement) {
          /*
            Réglage Paramètres > Vente > Paiements (24/12) : par défaut, rien ne
            part. La commande s'affiche « À rembourser » et le remboursement se
            fait depuis l'onglet Paiement (administrateur, gérant).
          */
          const mode = modeRemboursementLu(await this.settingsService.get(CLE_REMBOURSEMENT_ANNULATION));
          if (!rembourseALAnnulation(mode)) {
            this.logger.log(`Commande ${order.reference} annulée, payée : remboursement laissé à la main.`);
            break;
          }
          // Tenter le remboursement
          const refundResult = await this.paiementService.refundPaiement(paiement.id);
          if (!refundResult.success && !bonSiRemboursementEchoue(mode)) {
            this.logger.warn(
              `Commande ${order.reference} annulée : remboursement automatique échoué, à faire à la main.`,
            );
          } else if (!refundResult.success) {
            // Remboursement échoué → créer un voucher du montant de la commande
            const voucher = await this.prisma.voucher.create({
              data: {
                code: `CNR-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`,
                initial_amount: paiement.amount,
                remaining_amount: paiement.amount,
                customer_id: order.customer_id,
                expires_at: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000), // 90 jours
                created_by: meta?.userId || null,
              },
            });
            // Stocker le voucher dans le meta pour la notification
            if (meta) {
              meta._voucher = voucher;
            }
          }
        }
        break;
    }
  }

  // Vérifier le paiement
  async checkPayment(orderData: CreateOrderDto) {
    if (!orderData.paiement_id) {
      return null;
    }
    const payment = await this.prisma.paiement.findUnique({
      where: {
        id: orderData.paiement_id,
        order_id: null,
      },
    });

    if (!payment) {
      throw new NotFoundException('Paiement non trouvé');
    }

    if (payment.status !== PaiementStatus.SUCCESS) {
      throw new BadRequestException("Le paiement n'est pas encore validé");
    }

    return payment;
  }

  /**
   * Filtre des statistiques `/orders/statistics`. Une commande du site à
   * payer à la livraison, pas encore confirmée, passerait le `OR` (elle est
   * OFFLINE) : elle n'est pas encore une commande, elle est écartée. Écrit en
   * positif, sûr avec un canal vide.
   */
  buildWhereClause(filters?: QueryOrderDto) {
    if (!filters) {
      return { entity_status: { not: EntityStatus.DELETED }, AND: [PAS_A_CONFIRMER_WHERE, PAS_PANIER_ANNULE_PAR_CLIENT_WHERE] };
    }

    const {
      status,
      type,
      customerId,
      restaurantId,
      startDate,
      endDate,
      minAmount,
      maxAmount,
    } = filters;

    return {
      entity_status: { not: EntityStatus.DELETED },
      OR: [
        { paied: true },
        { payment_method: PaymentMethod.OFFLINE },
        { auto: false }
      ],
      ...(status && { status }),
      ...(type && { type }),
      ...(customerId && { customer_id: customerId }),
      ...(startDate &&
        endDate && {
        created_at: {
          gte: new Date(startDate),
          lte: new Date(endDate),
        },
      }),
      ...(minAmount && { amount: { gte: minAmount } }),
      ...(maxAmount && { amount: { lte: maxAmount } }),
      ...(restaurantId && { restaurant_id: restaurantId }),
      // Un panier annulé par le client reste actif depuis le 25/11 : il n'est pas une commande.
      AND: [PAS_A_CONFIRMER_WHERE, PAS_PANIER_ANNULE_PAR_CLIENT_WHERE],
    };
  }

  /**
   * Remise accordée pour les points demandés, et points que la commande doit
   * enregistrer (ceux que la remise coûte vraiment, voir
   * `calculerRemiseFidelite`). Les deux chemins de création l'appellent.
   *
   * La réduction n'est accordée QUE si la commande pourra réellement consommer
   * ces points (mêmes préconditions que LoyaltyService.redeemPoints). Sinon on
   * afficherait une réduction « fantôme » jamais déduite côté fidélité : c'est
   * exactement la source du bug « le client garde ses points ».
   *
   * Solde comparé : le solde DISPONIBLE, sans les points déjà promis à une
   * autre commande payée dont le retrait n'est pas encore enregistré. Sinon
   * les mêmes points payaient deux paniers.
   */
  async remiseFidelite(params: {
    customer_id: string;
    total_points: number;
    points?: number | null;
    netAmount: number;
    autresRemises?: number;
  }): Promise<RemiseFidelite> {
    // Pas de points demandés → aucune réduction, aucune lecture.
    if (!params.points || params.points <= 0) return AUCUNE_REMISE_FIDELITE;

    const [config, engages] = await Promise.all([
      this.loyaltyService.getConfig(),
      this.loyaltyService.pointsEngages(params.customer_id),
    ]);
    return calculerRemiseFidelite({
      pointsDemandes: params.points,
      soldeDisponible: params.total_points - engages,
      assiette: params.netAmount,
      autresRemises: params.autresRemises,
      reglages: config,
    });
  }

  //Calculer le prix si promotion et création de l'utilisation de la promotion
  async calculatePromotionPrice(
    promotion_id: string | undefined,
    customerData: {
      customer_id: string;
      loyalty_level: LoyaltyLevel | undefined;
    },
    totalDishes: number,
    orderItems: { dish_id: string; quantity: number; price: number }[],
  ): Promise<{
    discount_amount: number;
    buyXGetY_amount: number;
    final_amount: number;
    applicable: boolean;
    reason?: string;
    error_key?: PromotionErrorKeys;
    data?: any;
    offers_dishes: { dish_id: string; quantity: number; price: number }[];
  } | null> {

    if (!promotion_id) return null;
    const canUse = await this.promotionService.canCustomerUsePromotion(
      promotion_id,
      customerData.customer_id,
    );
    if (!canUse.allowed) {
      return null;
    }
    // Calculer la réduction
    const discount = await this.promotionService.calculateDiscount(
      promotion_id,
      totalDishes,
      customerData.customer_id,
      orderItems,
      customerData.loyalty_level,
    );
    if (!discount.applicable) {
      return null;
    }

    return discount;
  }
}
