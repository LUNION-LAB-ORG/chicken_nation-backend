import { BadRequestException, ForbiddenException, Injectable, Logger } from '@nestjs/common';
import { estBloque, MESSAGE_CLIENT_BLOQUE } from 'src/modules/customer/client-bloque.rules';
import { MESSAGE_MENUS_ETUDIANTS } from './menus-etudiants.rules';
import { SettingsService } from 'src/modules/settings/settings.service';
import {
  Address,
  DeliveryService,
  Dish,
  EntityStatus,
  OrderStatus,
  OrderType,
  PaymentMethod
} from '@prisma/client';
import { JsonValue } from '@prisma/client/runtime/library';
import { GenerateDataService } from 'src/common/services/generate-data.service';
import { assertDishesAvailableNow, assertOrderTypeAllowed } from 'src/common/utils/dish-availability.util';
import { DishOptionService } from 'src/modules/menu/services/dish-option.service';
import { PrismaService } from 'src/database/services/prisma.service';
import { RestaurantService } from 'src/modules/restaurant/services/restaurant.service';
import { VoucherService } from 'src/modules/voucher/voucher.service';
import { PromoCodeService } from 'src/modules/promo-code/promo-code.service';
import { TurboService } from 'src/turbo/services/turbo.service';
import { OrderItemDto } from '../dto/order-create.dto';
import { nomSurLaCommande } from './nom-client.helper';
import { MapsService } from 'src/modules/maps/maps.service';
import { choisirRestaurant } from './acheminement.rules';
import {
  CanalClient,
  CLES_REGLAGES_COMMANDE,
  ModeReception,
  modeReception,
  ReglagesCommande,
  reglagesCommande,
} from './reglages-commande.rules';

@Injectable()
export class OrderV2Helper {
  private readonly logger = new Logger(OrderV2Helper.name);

  constructor(
    private prisma: PrismaService,
    private settingsService: SettingsService,
    private generateDataService: GenerateDataService,
    private restaurantService: RestaurantService,
    private readonly turboService: TurboService,
    private readonly maps: MapsService,
    private voucherService: VoucherService,
    private promoCodeService: PromoCodeService,
    private readonly dishOptionService: DishOptionService,
  ) {}

  /**
   * Taux des frais de service de `createv2`. Public pour que
   * `GET /orders/conditions-commande` publie exactement le taux facturé, sans
   * recopier la clé ni la valeur par défaut.
   */
  async getTaxRate(): Promise<number> {
    const val = await this.settingsService.getOrEnv('order_tax_rate', 'ORDER_TAX_RATE', '0.05');
    return Number(val);
  }

  /**
   * Types de commande, paiement permis et parcours d'une commande à payer à la
   * réception, pour l'application ET le site (26/11, Paramètres > Commandes).
   * Même lecture pour `GET /orders/conditions-commande` et pour le contrôle de
   * `createv2` : ni l'application ni le site ne montrent un choix que la
   * création refuserait. `livraisonCoupee` : la coupure temporaire de la
   * livraison, lue par l'appelant. L'ancien réglage du site
   * (`order_paiement_livraison_site`) n'est plus lu qu'ici, comme valeur de
   * départ du paiement d'une livraison (`reglages-commande.rules.ts`).
   *
   * `canal` : l'application et le site ont chacun LEUR paramétrage (26/11,
   * « le paramétrage pour le site et le paramétrage pour l'appli, pareil pour
   * commande à payer à la réception »). Les types et le parcours rendus sont
   * ceux de CE canal.
   */
  async reglagesCommande(
    livraisonCoupee: { disabled: boolean; message: string } | null | undefined,
    canal: CanalClient,
  ): Promise<{ types: ReglagesCommande; reception: ModeReception }> {
    const valeurs = await this.settingsService.getMany(CLES_REGLAGES_COMMANDE);
    return { types: reglagesCommande(valeurs, livraisonCoupee, canal), reception: modeReception(valeurs, canal) };
  }

  /**
    * Génère un numéro de commande unique
    * @returns Un numéro de commande au format ORD-YYMMDD-XXXXX
    */
  generateOrderReference(): string {
    const date = new Date();
    const year = date.getFullYear().toString().slice(-2);
    const month = (date.getMonth() + 1).toString().padStart(2, '0');
    const day = date.getDate().toString().padStart(2, '0');
    const random = Math.floor(10000 + Math.random() * 90000);

    return `ORD-${year}${month}${day}-${random}`;
  }

  async validateAddress(address: string) {
    if (!address) {
      throw new BadRequestException("L'adresse de livraison est requise pour cette commande.");
    }

    try {
      const parsedAddress = JSON.parse(address);

      // On s'assure que les coordonnées GPS sont bien présentes
      if (parsedAddress.latitude === undefined || parsedAddress.longitude === undefined) {
        throw new BadRequestException("L'adresse fournie ne contient pas de coordonnées GPS valides.");
      }

      return parsedAddress as Address;
    } catch (error) {
      if (error instanceof BadRequestException) throw error;
      throw new BadRequestException("Le format de l'adresse de livraison est invalide.");
    }
  }

  // Récupérer les données du client connecté
  async resolveCustomerData(
    { customer_id, fullname, phone, email }:
      { customer_id?: string, fullname?: string, phone?: string, email?: string }
  ) {
    if (!customer_id) {
      throw new BadRequestException('Aucun client sélectionné pour cette commande.');
    }

    const customer = await this.prisma.customer.findFirst({
      where: {
        id: customer_id,
        entity_status: { not: EntityStatus.DELETED },
      },
      include: {
        notification_settings: true,
      },
    });

    if (!customer) {
      throw new BadRequestException('Client introuvable ou compte supprimé.');
    }
    // Client bloqué (24/12) : sa garde le refuse déjà, ceci ferme toute autre entrée.
    if (estBloque(customer)) {
      throw new ForbiddenException(MESSAGE_CLIENT_BLOQUE);
    }

    const telephone = phone || customer.phone;
    return {
      customer_id: customer.id,
      loyalty_level: customer.loyalty_level ?? undefined,
      // Lu par le contrôle des plats réservés (audience ETUDIANT).
      profile_type: customer.profile_type,
      total_points: customer.total_points ?? 0,
      // Jamais « null null » pour un client sans nom (cf. nom-client.helper.ts).
      fullname: nomSurLaCommande(fullname, customer, telephone),
      phone: telephone,
      email: email || customer.email,
      expo_token: customer.notification_settings ? customer.notification_settings?.expo_push_token : null,
    };
  }

  // 1. Récupérer les détails des plats (Prix, Suppléments globaux) - Garde cette méthode
  async getDishesWithDetails(dishIds: string[]) {
    // ⚠️ Dédup obligatoire : le panier crée une ligne DISTINCTE par
    // (plat + épicé + suppléments) et une ligne-CADEAU duplique souvent un plat
    // déjà présent en ligne payante. findMany renvoie des lignes distinctes →
    // comparer à la liste brute rejetait ces paniers légitimes
    // (« n'existent plus au catalogue » alors que tout va bien).
    const uniqueDishIds = [...new Set(dishIds)];
    const dishes = await this.prisma.dish.findMany({
      where: {
        id: { in: uniqueDishIds },
        entity_status: EntityStatus.ACTIVE,
      },
    });

    if (dishes.length !== uniqueDishIds.length) {
      throw new BadRequestException('Un ou plusieurs plats de votre commande n\'existent plus au catalogue.');
    }

    // Créneau horaire de disponibilité : blocage serveur (l'app ne fait que masquer)
    assertDishesAvailableNow(dishes);

    // ⚠️ PAS de verrou composable global ici : depuis que la commande sait
    // porter les choix d'options, la règle est PAR LIGNE (« un plat composable
    // doit être composé »), appliquée dans calculateOrderDetails. Une
    // application qui ne sait pas composer n'envoie aucun choix et se fait
    // refuser là-bas, avec un message qui l'invite à se mettre à jour.

    return dishes;
  }

  // 2. NOUVEAU : Trouver un restaurant pour la LIVRAISON (Automatique)
  async findEligibleDeliveryRestaurant(addressData: Address, dishIds: string[]) {
    // a. Récupérer tous les restaurants actifs
    const restaurants = await this.prisma.restaurant.findMany({
      where: { entity_status: EntityStatus.ACTIVE },
      select: {
        id: true, name: true, latitude: true, longitude: true, schedule: true, apikey: true,
      },
    });

    const eligibleRestaurants: {
      name: string;
      id: string;
      longitude: number | null;
      latitude: number | null;
      schedule: JsonValue;
      apikey: string | null;
    }[] = [];

    // Dédup : l'app crée une ligne distincte par (dish + epice + supplements),
    // donc dishIds peut contenir le même dish_id plusieurs fois. Le count Prisma
    // est distinct par défaut, il faut comparer à uniqueDishIds.length.
    const uniqueDishIds = [...new Set(dishIds)];

    // b. Filtrer : Ouverts + Possèdent TOUS les plats
    for (const r of restaurants) {
      const schedule = JSON.parse(r.schedule?.toString() ?? '[]');
      if (!this.restaurantService.isRestaurantOpen(schedule)) continue;

      // On compte si ce restaurant possède bien les X plats demandés
      const availableDishesCount = await this.prisma.dish.count({
        where: {
          id: { in: uniqueDishIds },
          dish_excluded_restaurants: { none: { restaurant_id: r.id } },
        },
      });

      if (availableDishesCount === uniqueDishIds.length) {
        eligibleRestaurants.push(r);
      }
    }

    if (eligibleRestaurants.length === 0) {
      throw new BadRequestException("Actuellement, aucun restaurant ouvert ne propose l'ensemble de ces plats.");
    }

    // c. Le plus proche PAR LA ROUTE parmi les éligibles, pas à vol d'oiseau
    //    (cf. acheminement.rules : la lagune et le péage du pont HKB).
    const adresse = { latitude: addressData.latitude, longitude: addressData.longitude };
    const choix = await choisirRestaurant(eligibleRestaurants, adresse, (r) =>
      this.maps.distanceRoutiereMetres({
        originLat: r.latitude!,
        originLng: r.longitude!,
        destLat: adresse.latitude,
        destLng: adresse.longitude,
      }),
    );
    if (!choix) {
      throw new BadRequestException("Actuellement, aucun restaurant ouvert ne propose l'ensemble de ces plats.");
    }
    if (choix.renverse) {
      this.logger.log(
        `Acheminement par la route : ${choix.restaurant.name} retenu alors qu'un autre était plus proche à vol d'oiseau (${adresse.latitude},${adresse.longitude})`,
      );
    }
    return choix.restaurant;
  }

  // 3. NOUVEAU : Valider le choix du client pour EMPORTER / SUR PLACE (Manuel)
  async validateRestaurantChoice(restaurant_id: string, dishIds: string[]) {
    const restaurant = await this.prisma.restaurant.findFirst({
      where: { id: restaurant_id, entity_status: EntityStatus.ACTIVE },
      select: {
        id: true, name: true, latitude: true, longitude: true, schedule: true, apikey: true,
      },
    });

    if (!restaurant) {
      throw new BadRequestException('Le restaurant sélectionné est introuvable.');
    }

    const schedule = JSON.parse(restaurant.schedule?.toString() ?? '[]');
    if (!this.restaurantService.isRestaurantOpen(schedule)) {
      throw new BadRequestException(`Le restaurant ${restaurant.name} est actuellement fermé.`);
    }

    // Vérifier l'inventaire de ce restaurant spécifique.
    // Dédup : dishIds peut contenir le même dish_id plusieurs fois (épicé / non-épicé,
    // suppléments différents). Le count Prisma est distinct, on compare donc à
    // uniqueDishIds.length pour éviter de bloquer à tort.
    const uniqueDishIds = [...new Set(dishIds)];
    const availableDishesCount = await this.prisma.dish.count({
      where: {
        id: { in: uniqueDishIds },
        dish_excluded_restaurants: { none: { restaurant_id: restaurant.id } },
      },
    });

    if (availableDishesCount !== uniqueDishIds.length) {
      throw new BadRequestException(`Le restaurant ${restaurant.name} ne dispose pas de tous les plats sélectionnés pour le moment.`);
    }

    return restaurant;
  }

  // Calculer les détails de la commande avec précision (Quantités + Suppléments)
  async calculateOrderDetails(items: OrderItemDto[], dishes: Dish[], type?: OrderType, giftIndexes?: Set<number>, giftSuppByLine?: Map<number, Set<string>>) {
    let netAmount = 0;
    const orderItems: any[] = [];

    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      // Ligne-cadeau (GIFT déjà validé côté service) : facturée à 0 fr, quantité 1,
      // sans suppléments. Le plat reste validé (existence + available_order_types).
      const isGift = giftIndexes?.has(i) ?? false;
      const dish = dishes.find((d) => d.id === item.dish_id);

      if (!dish) {
        throw new BadRequestException('Un ou plusieurs plats sont introuvables.');
      }

      // Bloquer côté serveur si le plat n'est pas disponible pour ce mode de commande
      // (le garde-fou app est insuffisant : payload direct ou items legacy sans champ).
      if (type && Array.isArray(dish.available_order_types) && dish.available_order_types.length > 0
          && !dish.available_order_types.includes(type)) {
        const labels: Partial<Record<OrderType, string>> = {
          [OrderType.DELIVERY]: 'à livrer',
          [OrderType.PICKUP]: 'à emporter',
          [OrderType.TABLE]: 'sur place',
        };
        throw new BadRequestException(
          `Le plat « ${dish.name} » n'est pas disponible ${labels[type] ?? 'pour ce mode de commande'}.`,
        );
      }

      let supplementsTotal = 0;
      const supplementsData: any[] = [];

      // 1. Gestion des suppléments avec prise en compte de la QUANTITÉ (ignorés pour un cadeau)
      if (!isGift && item.supplements && item.supplements.length > 0) {
        const supplementIds = item.supplements.map(s => s.id);

        const dbSupplements = await this.prisma.supplement.findMany({
          where: {
            id: { in: supplementIds },
            available: true,
            // Modèle exclusion : un supplément ne peut être commandé pour un plat
            // que s'il n'est PAS exclu de ce plat (parité avec la v1).
            dish_excluded_supplements: { none: { dish_id: dish.id } },
          },
        });

        if (dbSupplements.length !== item.supplements.length) {
          throw new BadRequestException('Un ou plusieurs suppléments sont invalides ou indisponibles pour ce plat.');
        }

        // Mode de commande : suppléments compatibles avec le type choisi
        assertOrderTypeAllowed(dbSupplements, type ?? null, 'supplément');

        // Suppléments OFFERTS sur cette ligne (GIFT validé côté service) → 0 fr.
        const giftSupps = giftSuppByLine?.get(i);
        // On associe chaque supplément demandé avec son prix en base de données
        for (const reqSupp of item.supplements) {
          const dbSupp = dbSupplements.find(s => s.id === reqSupp.id);
          if (dbSupp) {
            const isGiftSupp = giftSupps?.has(reqSupp.id) ?? false;
            const unit = isGiftSupp ? 0 : dbSupp.price; // cadeau → 0 fr
            const qty = isGiftSupp ? 1 : reqSupp.quantity; // cadeau → quantité 1
            supplementsData.push({
              id: dbSupp.id,
              name: dbSupp.name,
              price: unit,
              quantity: qty,
              category: dbSupp.category,
              // Marqueur explicite « offert » (l'app + le backoffice l'affichent).
              // Le prix 0 sert de repli pour les commandes créées avant ce flag.
              offert: isGiftSupp,
            });
            supplementsTotal += (unit * qty);
          }
        }
      }

      // 1 bis. MENUS COMPOSABLES : choix retenus par le client.
      //
      // Le prix vient de la BASE, jamais de ce que l'application annonce : un
      // client qui trafiquerait sa requête pour s'offrir un format XL à zéro
      // franc paierait quand même le vrai tarif. Les bornes du plat sont
      // vérifiées au passage (une sauce et une seule, format obligatoire).
      //
      // Un plat ordinaire ne déclenche AUCUNE requête : tant que le catalogue
      // n'a pas de menu composable, ce chemin est strictement neutre.
      /**
       * CADEAU sur un plat composable : le client n'a composé nulle part.
       *
       * Un cadeau ne passe par aucun écran de composition, l'application
       * l'envoie sans le moindre choix. La commande ENTIÈRE était donc refusée,
       * articles payants compris, avec un message demandant d'ouvrir depuis le
       * panier un article qui ne s'y trouve pas. On applique ici la composition
       * par défaut du plat, celle que le gestionnaire a désignée.
       */
      const choixOfferts =
        isGift && dish.composable && (item.option_item_ids?.length ?? 0) === 0
          ? await this.dishOptionService.choixParDefaut(dish.id)
          : null;

      // `null` signifie qu'un groupe obligatoire n'a aucun choix disponible :
      // le plat est mal configuré. Le dire ici, plutôt que de laisser tomber le
      // refus générique « mettez à jour l'application », qui n'a aucun sens
      // pour un cadeau et enverrait le client dans un écran inexistant.
      if (isGift && dish.composable && choixOfferts === null) {
        throw new BadRequestException(
          `${dish.name} ne peut pas être offert pour le moment : un de ses choix obligatoires n'a aucune option disponible.`,
        );
      }

      const choixDemandes = choixOfferts ?? item.option_item_ids ?? [];

      const { total: optionsBrutes, items: optionsBrutesRetenues } =
        dish.composable || choixDemandes.length > 0
          ? await this.dishOptionService.resoudreSelection(dish.id, choixDemandes)
          : { total: 0, items: [] };

      /**
       * Composition offerte : le supplément de prix de chaque choix est remis à
       * zéro sur la ligne enregistrée. Sans cela, le reçu et le détail de la
       * commande afficheraient « XL +1 000 F » sur une ligne où rien n'a été
       * encaissé, et le total ne se retrouverait pas à la lecture.
       */
      const optionsRetenues = choixOfferts
        ? optionsBrutesRetenues.map((o) => ({ ...o, price_delta: 0 }))
        : optionsBrutesRetenues;

      /**
       * La composition par défaut d'un cadeau ne se facture PAS : le client n'a
       * rien ajouté, il reçoit le plat tel que la maison le sert. La règle
       * « un cadeau couvre la base, pas ce que le client ajoute par dessus »
       * garde tout son sens dès qu'il compose lui-même, cas où
       * `choixOfferts` vaut null et où le total est facturé comme avant.
       */
      const optionsUnitaire = choixOfferts ? 0 : optionsBrutes;

      // 2. Prix de base du plat — 0 fr pour un cadeau, sinon prix (promotion plat éventuelle).
      const dishBasePrice = isGift
        ? 0
        : (dish.is_promotion && dish.promotion_price !== null)
          ? dish.promotion_price
          : dish.price;

      // 3. Quantité — forcée à 1 pour un cadeau (on n'offre pas N plats sur une ligne-cadeau).
      const quantity = isGift ? 1 : item.quantity;

      // 4. Prix unitaire global (Prix unitaire * Quantité)
      const singleItemTotal = dishBasePrice * quantity;

      // 4 bis. Options : elles appartiennent à CHAQUE exemplaire, donc elles
      // suivent la quantité. Deux burgers en format Menu se facturent deux
      // fois le supplément de format, pas une seule.
      //
      // Un cadeau couvre le PLAT DE BASE, pas ce que le client ajoute par
      // dessus : ses options payantes restent dues. Sans cette règle, un burger
      // offert emporterait aussi son format à deux mille francs.
      const optionsTotal = optionsUnitaire * quantity;

      // 5. Prix total pour cette ligne (plat + options + suppléments)
      const lineTotal = singleItemTotal + optionsTotal + supplementsTotal;
      netAmount += lineTotal;

      orderItems.push({
        dish_id: item.dish_id,
        quantity,
        amount: singleItemTotal,
        dishPrice: dishBasePrice,
        // Prix unitaire des seules options, isolé du prix du plat : les
        // promotions ciblées s'appuient dessus pour remiser la ligne réelle.
        optionsUnitPrice: optionsUnitaire,
        supplementsPrice: optionsTotal + supplementsTotal,
        // Ce que la ligne a RÉELLEMENT coûté, figé à la commande.
        lineTotal,
        epice: item.epice,
        supplements: supplementsData,
        options: optionsRetenues,
      });
    }

    // Statistiques pour l'affichage ou les logs
    const totalSupplements = orderItems.reduce((sum, item) => sum + item.supplementsPrice, 0);
    const totalDishes = orderItems.reduce((sum, item) => sum + item.amount, 0);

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


  // Appliquer un code promo ou un voucher
  // Retourne { discount, type } pour savoir quel type a été appliqué
  // orderItems est requis pour appliquer correctement les codes promo ciblés
  // (SPECIFIC_PRODUCTS / CATEGORIES) : la remise est calculée sur le subtotal
  // des items éligibles uniquement.
  async applyPromoCode(
    code?: string,
    customer_id?: string,
    netAmount?: number,
    orderItems?: { dish_id: string; quantity: number; price: number }[],
    // Lignes de menus étudiants déjà retirées de netAmount et d'orderItems
    // (menus-etudiants.rules, 24/12) : un code sur un panier qui n'a qu'eux
    // est refusé en clair, au lieu d'être ignoré sans un mot.
    menusEtudiants = 0,
  ): Promise<{ discount: number; type: 'PROMO_CODE' | 'VOUCHER' | null; promoCodeId?: string }> {
    if (code && customer_id && menusEtudiants > 0 && !(Number(netAmount) > 0)) {
      throw new BadRequestException(MESSAGE_MENUS_ETUDIANTS);
    }
    if (!code || !customer_id || !netAmount) return { discount: 0, type: null };

    // 1. Essayer d'abord comme Code Promo (PromoCode)
    try {
      const promoResult = await this.promoCodeService.applyPromoCode(
        code,
        customer_id,
        netAmount,
        orderItems,
      );
      if (promoResult.isValid && promoResult.discountAmount > 0) {
        return {
          discount: Math.min(promoResult.discountAmount, netAmount),
          type: 'PROMO_CODE',
          promoCodeId: promoResult.promoCode.id,
        };
      }
    } catch {
      // Code promo non trouvé ou invalide → on essaie comme voucher
    }

    // 2. Fallback : Essayer comme Voucher
    try {
      const voucherResult = await this.voucherService.checkValidityForCustomer(code, customer_id);
      if (voucherResult.isValid) {
        const discountToApply = Math.min(voucherResult.remainingAmount, netAmount);
        if (discountToApply > 0) {
          return { discount: discountToApply, type: 'VOUCHER' };
        }
      }
    } catch {
      // Voucher non trouvé ou invalide
    }

    // 3. Aucun des deux n'a fonctionné
    throw new BadRequestException('Code promo invalide ou introuvable');
  }

  // Calculer les taxes avec arrondi au 10 supérieur
  async calculateTax(netAmount: number): Promise<number> {
    try {
      // 1. Calcul du montant brut de la taxe
      const taxRate = await this.getTaxRate();
      const rawTax = netAmount * taxRate;

      // 2. Application de l'arrondi : Math.ceil(valeur / 10) * 10
      // Ex: 143.2 -> 14.32 (ceil) -> 15 -> 150
      const roundedTax = Math.ceil(rawTax / 10) * 10;

      return roundedTax;

    } catch (error) {
      console.error("Erreur lors du calcul de la taxe:", error);
      // En cas d'erreur, on retourne 0 par sécurité
      return 0;
    }
  }

  // ⚠️ Le calcul des frais de livraison vit désormais dans DeliveryFeeHelper
  // (source de vérité unique) — OrderService l'appelle directement.

  // Déterminer le status à partir de la méthode de paiement, le type de commande et du paiement
  // Tous les types de commande paient en ligne (ONLINE)
  getOrderStatus(paymentMethod: PaymentMethod, orderType: OrderType): OrderStatus {

    // A Livrer
    if (orderType === OrderType.DELIVERY) {
      return OrderStatus.PENDING;
    }

    // Emporter et Table
    if (orderType === OrderType.PICKUP || orderType === OrderType.TABLE) {
      return OrderStatus.PENDING;
    }

    throw new BadRequestException('Type de commande non supporté');
  }
}
