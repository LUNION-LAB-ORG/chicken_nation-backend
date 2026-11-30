import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { estUuid, parIdentifiantOuReference } from 'src/common/utils/identifiant.util';
import { Customer, EntityStatus, OrderStatus, Prisma, SpiceLevel, User } from '@prisma/client';
import type { Request } from 'express';
import { AudienceContext, composableClause, dishAudienceClause, litCapaciteComposable } from '../utils/dish-audience.util';
import { finDePromotionEnregistree } from '../utils/promotion-plat.rules';
import { porteeCategorie } from '../utils/vitrine-promotions.util';
import { QueryResponseDto } from 'src/common/dto/query-response.dto';
import { PrismaService } from 'src/database/services/prisma.service';
import { CreateDishDto } from 'src/modules/menu/dto/create-dish.dto';
import { UpdateDishDto } from 'src/modules/menu/dto/update-dish.dto';
import { DishEvent } from 'src/modules/menu/events/dish.event';
import { QueryDishDto } from '../dto/query-dish.dto';
import { S3Service } from '../../../s3/s3.service';
import { GenerateDataService } from 'src/common/services/generate-data.service';

@Injectable()
export class DishService {
  private readonly logger = new Logger(DishService.name);

  constructor(
    private prisma: PrismaService,
    private dishEvent: DishEvent,
    private readonly s3service: S3Service,
    private readonly generateDataService: GenerateDataService
  ) { }

  /**
   * Résout le contexte d'audience d'une requête de lecture de plats/catégories
   * (le « masque »). Règle unique, partagée par toutes les listes :
   *
   *  - STAFF (User, possède `role`) SANS `customerId` → gestion des menus :
   *    AUCUN filtre, voit TOUT le catalogue.
   *  - STAFF AVEC `customerId` → prise de commande POUR ce client : filtre par
   *    l'audience de ce client cible.
   *  - CLIENT app (token) → filtre par lui-même. `customerId` est IGNORÉ ici :
   *    un client ne peut pas usurper l'audience d'un autre.
   *  - Invité (aucun principal) → plats PUBLIC uniquement.
   *
   * ⚠️ Le masque ne s'applique donc côté backoffice QUE dans la prise de
   * commande (customerId fourni) — jamais en gestion des menus.
   */
  async resolveAudience(
    principal?: Customer | User,
    customerId?: string,
    /**
     * En-têtes de la requête, pour lire la capacité déclarée par l'application
     * (`x-app-composable`). Absents sur les appels internes, ce qui laisse le
     * verrou composable fermé par défaut.
     */
    headers?: unknown,
  ): Promise<AudienceContext> {
    const composable = litCapaciteComposable(headers);
    const isStaff = !!principal && 'role' in principal;
    if (isStaff) {
      if (customerId) {
        const customer = await this.prisma.customer.findUnique({
          where: { id: customerId },
        });
        return { apply: true, customer: customer ?? undefined, staff: true, composable };
      }
      return { apply: false, staff: true, composable };
    }
    return {
      apply: true,
      customer: principal as Customer | undefined,
      staff: false,
      composable,
    };
  }

  /**
   * Contexte des relectures INTERNES au service (retour de create/update). Le
   * plat vient d'être écrit par un membre du personnel : il doit être relu
   * intégralement, plat composable compris, sinon créer un menu composable
   * renverrait « Plat non trouvé ».
   */
  private static readonly INTERNE: AudienceContext = { apply: false, staff: true };

  private async uploadImage(image?: Express.Multer.File) {
    if (!image || !image.buffer) return null;
    return await this.s3service.uploadFile({
      buffer: image.buffer,
      path: 'chicken-nation/dishes',
      originalname: image.originalname,
      mimetype: image.mimetype,
    });
  }

  private normalizeIds(value?: string[] | string): string[] {
    if (!value) return [];
    return typeof value === 'string' ? [value] : value;
  }

  /**
   * Modèle "tout par défaut − exclusions".
   * Pour chaque plat, calcule l'effectif = (tous les suppléments / tous les restaurants
   * actifs) MOINS les exclusions du plat, et renvoie ces ensembles sous les MÊMES champs
   * `dish_supplements: [{ supplement }]` / `dish_restaurants: [{ restaurant }]` qu'avant
   * (compatibilité apps). Joint aussi les ids exclus (pour le backoffice).
   *
   * Public : utilisé par CategoryService.findOne pour populater les dishes d'une catégorie
   * avec leurs suppléments/restaurants effectifs.
   */
  async withEffective<T extends { id: string }>(dishes: T[]) {
    if (dishes.length === 0) return [] as (T & {
      dish_supplements: { supplement: unknown }[];
      dish_restaurants: { restaurant: unknown }[];
      excluded_supplement_ids: string[];
      excluded_restaurant_ids: string[];
    })[];

    const dishIds = dishes.map((d) => d.id);
    const [allSupplements, allRestaurants, exclSupp, exclResto] = await Promise.all([
      // Ordre voulu par le gestionnaire, appliqué DÈS LA SOURCE : c'est cette
      // liste qui alimente les suppléments du détail d'un plat côté mobile.
      this.prisma.supplement.findMany({
        where: { available: true },
        orderBy: [{ position: 'asc' }, { name: 'asc' }],
      }),
      /**
       * ⚠️ FAILLE CRITIQUE CORRIGEE : cette requête n'avait AUCUN `select`.
       *
       * La ligne Restaurant complète était recollée sous chaque plat, donc
       * servie telle quelle par les routes PUBLIQUES du catalogue. Vérifié en
       * production : `GET /dishes` sans jeton renvoyait 284 Ko contenant 85
       * clés API Turbo et 68 jetons OAuth HubRise, en clair. N'importe qui
       * pouvait dès lors dispatcher ou annuler des courses et piloter le
       * catalogue HubRise au nom de Chicken Nation.
       *
       * C'est exactement la fuite déclarée fermée le 31/07 sur `/restaurants` :
       * elle était restée grande ouverte par la charge utile des menus. La
       * leçon est de ne jamais renvoyer une ligne Restaurant sans liste
       * blanche, quel que soit le chemin.
       */
      this.prisma.restaurant.findMany({
        where: { entity_status: EntityStatus.ACTIVE },
        select: {
          id: true,
          name: true,
          manager: true,
          description: true,
          image: true,
          address: true,
          latitude: true,
          longitude: true,
          phone: true,
          email: true,
          schedule: true,
          entity_status: true,
          created_at: true,
          updated_at: true,
        },
      }),
      this.prisma.dishExcludedSupplement.findMany({ where: { dish_id: { in: dishIds } } }),
      this.prisma.dishExcludedRestaurant.findMany({ where: { dish_id: { in: dishIds } } }),
    ]);

    const suppExclByDish = new Map<string, Set<string>>();
    for (const e of exclSupp) {
      let set = suppExclByDish.get(e.dish_id);
      if (!set) { set = new Set(); suppExclByDish.set(e.dish_id, set); }
      set.add(e.supplement_id);
    }
    const restoExclByDish = new Map<string, Set<string>>();
    for (const e of exclResto) {
      let set = restoExclByDish.get(e.dish_id);
      if (!set) { set = new Set(); restoExclByDish.set(e.dish_id, set); }
      set.add(e.restaurant_id);
    }

    return dishes.map((d) => {
      const sExcl = suppExclByDish.get(d.id) ?? new Set<string>();
      const rExcl = restoExclByDish.get(d.id) ?? new Set<string>();
      return {
        ...d,
        dish_supplements: allSupplements
          .filter((s) => !sExcl.has(s.id))
          .map((supplement) => ({ supplement })),
        dish_restaurants: allRestaurants
          .filter((r) => !rExcl.has(r.id))
          .map((restaurant) => ({ restaurant })),
        excluded_supplement_ids: [...sExcl],
        excluded_restaurant_ids: [...rExcl],
      };
    });
  }

  async create(req: Request, createDishDto: CreateDishDto, image?: Express.Multer.File) {
    const user = req.user as User;
    // On retire les anciens champs (restaurant_ids/supplement_ids, désormais ignorés)
    // et les nouvelles listes d'exclusions du payload destiné à la table Dish.
    const {
      restaurant_ids,
      supplement_ids,
      excluded_restaurant_ids,
      excluded_supplement_ids,
      manage_exclusions,
      ...dishData
    } = createDishDto;
    void restaurant_ids;
    void supplement_ids;
    void manage_exclusions;

    // Garde l'ancien booléen cohérent avec le nouvel état 3 valeurs (compat app/web).
    if (dishData.spice_level !== undefined) {
      dishData.is_alway_epice = dishData.spice_level === SpiceLevel.ALWAYS;
    }

    const uploadResult = await this.uploadImage(image);

    const dish = await this.prisma.dish.create({
      data: {
        ...dishData,
        // Fin de la promotion (30/11) : effacée hors promotion, refusée si déjà passée.
        ...finDePromotionEnregistree(dishData, new Date()),
        image: uploadResult?.key ?? dishData.image,
        entity_status: EntityStatus.ACTIVE,
        reference: this.generateDataService.generateReference(dishData.name),
      },
    });

    // Enregistrer les exclusions (ce que le plat NE propose PAS / où il N'est PAS vendu)
    const exclSupp = this.normalizeIds(excluded_supplement_ids);
    if (exclSupp.length) {
      await this.prisma.dishExcludedSupplement.createMany({
        data: exclSupp.map((supplement_id) => ({ dish_id: dish.id, supplement_id })),
        skipDuplicates: true,
      });
    }
    const exclResto = this.normalizeIds(excluded_restaurant_ids);
    if (exclResto.length) {
      await this.prisma.dishExcludedRestaurant.createMany({
        data: exclResto.map((restaurant_id) => ({ dish_id: dish.id, restaurant_id })),
        skipDuplicates: true,
      });
    }

    this.dishEvent.createDish({
      actor: { ...user, restaurant: null },
      dish,
    });

    return this.findOne(dish.id, undefined, DishService.INTERNE);
  }

  async findAll(
    query: { all: boolean } = { all: false },
    audience: AudienceContext = { apply: false },
  ) {
    const where: Prisma.DishWhereInput = {
      private: query.all ? undefined : false,
      entity_status: EntityStatus.ACTIVE,
      // Verrou composable : `all=true` (route publique `/dishes/get-all`,
      // consommée par l'application cliente) N'ouvre PAS ce filtre-là.
      ...composableClause(audience),
    };
    // Filtre audience : jamais pour le backoffice `all=true`, sinon selon le
    // contexte résolu (client → par lui ; invité → publics ; staff → aucun).
    if (!query.all && audience.apply) {
      where.AND = [dishAudienceClause(audience.customer)];
    }
    const dishes = await this.prisma.dish.findMany({
      where,
      include: { category: true },
      orderBy: { name: 'asc' },
    });
    return this.withEffective(dishes);
  }

  async findMany(
    filter: QueryDishDto,
    audience: AudienceContext = { apply: false },
  ): Promise<QueryResponseDto<unknown>> {
    const { search, status, categoryId, minPrice, maxPrice, page = 1, limit = 10, sortBy = "name", sortOrder = "asc" } = filter;

    const where: Prisma.DishWhereInput = {
      entity_status: EntityStatus.ACTIVE,
      private: false,
      ...composableClause(audience),
    };
    // Conditions cumulables, empilées puis posées en `AND`. La portée par
    // catégorie a besoin d'un `OR` quand la catégorie est une vitrine de
    // promotions, or `where.OR` est déjà pris par la recherche par nom :
    // l'écraser ferait disparaître l'un des deux filtres sans bruit.
    const conditions: Prisma.DishWhereInput[] = [];

    // Masque audience : appliqué UNIQUEMENT pour un client cible (client app,
    // ou client d'une prise de commande). Staff en gestion des menus → non.
    if (audience.apply) {
      conditions.push(dishAudienceClause(audience.customer));
    }
    if (search) {
      where.OR = [
        { name: { contains: search, mode: 'insensitive' } },
        { description: { contains: search, mode: 'insensitive' } },
      ];
    }
    if (status) {
      where.entity_status = status;
    }
    if (categoryId) {
      const vitrine = await this.prisma.category.findFirst({
        where: {
          id: categoryId,
          auto_promotions: true,
          entity_status: EntityStatus.ACTIVE,
        },
        select: { id: true },
      });
      conditions.push(porteeCategorie(categoryId, vitrine !== null));
    }
    if (minPrice) {
      where.price = { gte: minPrice };
    }
    if (maxPrice) {
      where.price = { lte: maxPrice };
    }

    if (conditions.length > 0) {
      where.AND = conditions;
    }

    const [count, dishesRaw] = await Promise.all([
      this.prisma.dish.count({ where }),
      this.prisma.dish.findMany({
        where,
        include: { category: true },
        orderBy: { [sortBy]: sortOrder },
        skip: (page - 1) * limit,
        take: limit,
      }),
    ]);

    const dishes = await this.withEffective(dishesRaw);

    return {
      data: dishes,
      meta: {
        total: count,
        page,
        limit,
        totalPages: Math.ceil(count / limit),
      },
    };
  }

  /**
   * Détail d'un plat. `audience` sert UNIQUEMENT au verrou composable ici : le
   * masque d'audience n'est volontairement pas appliqué sur cette route, qui
   * n'a jamais filtré et sert aussi les favoris et les liens directs.
   */
  async findOne(
    id: string,
    customerId?: string,
    audience: AudienceContext = { apply: false, staff: false },
  ) {
    const whereCondition = parIdentifiantOuReference(id);

    const dish = await this.prisma.dish.findFirst({
      where: { ...whereCondition, ...composableClause(audience) },
      include: {
        category: true,
        // ⚠️ Plus la liste des favoris du plat : route publique, sans jeton,
        // elle donnait l'identifiant de CHAQUE client ayant mis ce plat en
        // favori. `isFavorite` est calculé à part, pour le seul client demandé.

        // MENUS COMPOSABLES : les questions posées au client avant le panier.
        // Servies UNIQUEMENT sur le détail, jamais dans les listes : une carte
        // de cinquante plats n'a pas à transporter leurs options.
        //
        // Les choix indisponibles sont envoyés avec leur drapeau plutôt que
        // filtrés : l'écran de composition les grise, ce qui explique au client
        // pourquoi sa sauce habituelle manque, au lieu de la faire disparaître.
        option_groups: {
          orderBy: { position: 'asc' },
          include: {
            items: {
              orderBy: { position: 'asc' },
              include: {
                supplement: { select: { id: true, name: true, price: true } },
              },
            },
          },
        },
      },
    });

    if (!dish || dish.entity_status !== EntityStatus.ACTIVE) {
      throw new NotFoundException(`Plat non trouvée`);
    }

    const [[withEff], isFavorite] = await Promise.all([
      this.withEffective([dish]),
      this.estFavoriDuClient(dish.id, customerId),
    ]);
    return { ...withEff, isFavorite };
  }

  /**
   * Ce plat est-il dans les favoris de CE client ? Une seule ligne lue, jamais
   * la liste des clients qui l'ont en favori. Un identifiant qui n'a pas la
   * forme d'un UUID répond non sans interroger la base (colonne UUID).
   */
  private async estFavoriDuClient(dishId: string, customerId?: string): Promise<boolean> {
    if (!customerId || !estUuid(customerId)) return false;
    const favori = await this.prisma.favorite.findFirst({
      where: { dish_id: dishId, customer_id: customerId },
      select: { id: true },
    });
    return !!favori;
  }

  /**
   * Plats vendus dans un restaurant = plats actifs non privés qui NE sont PAS exclus
   * de ce restaurant (avec leurs suppléments effectifs).
   */
  async findByRestaurant(
    restaurantId: string,
    audience: AudienceContext = { apply: false, staff: false },
  ) {
    const excluded = await this.prisma.dishExcludedRestaurant.findMany({
      where: { restaurant_id: restaurantId },
      select: { dish_id: true },
    });
    const excludedDishIds = excluded.map((e) => e.dish_id);

    const dishes = await this.prisma.dish.findMany({
      where: {
        entity_status: EntityStatus.ACTIVE,
        private: false,
        // Verrou composable selon l'appelant. Fermé par défaut, ouvert pour le
        // personnel : cette route sert la carte d'un restaurant au backoffice.
        ...composableClause(audience),
        ...(excludedDishIds.length ? { id: { notIn: excludedDishIds } } : {}),
      },
      include: { category: true },
      orderBy: { name: 'asc' },
    });

    return this.withEffective(dishes);
  }

  async update(req: Request, id: string, updateDishDto: UpdateDishDto, image?: Express.Multer.File) {
    const user = req.user as User;
    void user;
    const dish = await this.findOne(id, undefined, DishService.INTERNE);

    const uploadResult = await this.uploadImage(image);

    const {
      restaurant_ids,
      supplement_ids,
      excluded_restaurant_ids,
      excluded_supplement_ids,
      manage_exclusions,
      ...dishData
    } = updateDishDto;
    void restaurant_ids;
    void supplement_ids;

    // Garde l'ancien booléen cohérent avec le nouvel état 3 valeurs (compat app/web).
    if (dishData.spice_level !== undefined) {
      dishData.is_alway_epice = dishData.spice_level === SpiceLevel.ALWAYS;
    }

    const dishUpdated = await this.prisma.dish.update({
      where: { id: dish.id },
      data: {
        ...dishData,
        // Fin de la promotion (30/11) : effacée hors promotion, refusée si déjà passée.
        ...finDePromotionEnregistree(dishData, new Date()),
        image: uploadResult?.key ?? dishData.image,
      },
    });

    // Chaque upload crée une clé NOUVELLE (`path/<timestamp>-nom`) : sans ce
    // nettoyage, l'ancien visuel resterait sur S3 indéfiniment à chaque
    // changement d'image. Best-effort APRÈS commit — un échec S3 ne doit
    // jamais faire échouer la mise à jour du plat.
    if (uploadResult?.key && dish.image && dish.image !== uploadResult.key) {
      this.s3service
        .deleteFile(dish.image)
        .catch((e) =>
          this.logger.warn(`Ancienne image plat non supprimée (${dish.image}) : ${e?.message}`),
        );
    }

    // Remplacement complet des exclusions si géré explicitement (manage_exclusions)
    // ou si une liste est fournie. manage_exclusions permet aussi de TOUT effacer (liste vide).
    if (manage_exclusions || excluded_supplement_ids !== undefined) {
      const ids = this.normalizeIds(excluded_supplement_ids);
      await this.prisma.dishExcludedSupplement.deleteMany({ where: { dish_id: dish.id } });
      if (ids.length) {
        await this.prisma.dishExcludedSupplement.createMany({
          data: ids.map((supplement_id) => ({ dish_id: dish.id, supplement_id })),
          skipDuplicates: true,
        });
      }
    }
    if (manage_exclusions || excluded_restaurant_ids !== undefined) {
      const ids = this.normalizeIds(excluded_restaurant_ids);
      await this.prisma.dishExcludedRestaurant.deleteMany({ where: { dish_id: dish.id } });
      if (ids.length) {
        await this.prisma.dishExcludedRestaurant.createMany({
          data: ids.map((restaurant_id) => ({ dish_id: dish.id, restaurant_id })),
          skipDuplicates: true,
        });
      }
    }

    this.dishEvent.updateDish(dishUpdated);

    return this.findOne(dish.id, undefined, DishService.INTERNE);
  }

  async remove(id: string) {
    const dish = await this.findOne(id, undefined, DishService.INTERNE);

    // Soft-delete : le plat passe en entity_status=DELETED, ses FK OrderItem restent
    // valides (Dish reste en base). Inutile de bloquer si des commandes existent —
    // c'est précisément le cas d'usage du soft-delete : retirer un plat du catalogue
    // sans casser l'historique.

    // Nettoyage des exclusions du plat (devenu invisible, plus de sens d'exclure)
    await this.prisma.dishExcludedRestaurant.deleteMany({ where: { dish_id: id } });
    await this.prisma.dishExcludedSupplement.deleteMany({ where: { dish_id: id } });

    const dishDeleted = await this.prisma.dish.update({
      where: { id: dish.id },
      data: { entity_status: EntityStatus.DELETED },
    });

    this.dishEvent.deleteDish(dishDeleted);

    return dishDeleted;
  }

  async findPopular(
    days: number = 30,
    limit: number = 4,
    audience: AudienceContext = { apply: false },
  ) {
    const dateLimit = new Date();
    dateLimit.setDate(dateLimit.getDate() - days);

    const recentOrders = await this.prisma.order.findMany({
      where: {
        created_at: { gte: dateLimit },
        status: { in: [OrderStatus.COMPLETED, OrderStatus.COLLECTED] }
      },
      select: { id: true },
    });

    const orderIds = recentOrders.map((order) => order.id);
    if (orderIds.length === 0) return [];

    const popularItems = await this.prisma.orderItem.groupBy({
      by: ['dish_id'],
      _sum: { quantity: true },
      where: { order_id: { in: orderIds } },
      orderBy: { _sum: { quantity: 'desc' } },
      take: limit,
    });

    if (popularItems.length === 0) return [];

    const dishIds = popularItems.map((item) => item.dish_id);
    const where: Prisma.DishWhereInput = {
      id: { in: dishIds },
      entity_status: EntityStatus.ACTIVE,
      private: false,
      ...composableClause(audience),
    };
    if (audience.apply) {
      where.AND = [dishAudienceClause(audience.customer)];
    }
    const dishes = await this.prisma.dish.findMany({
      where,
      include: { category: true },
    });

    return popularItems
      .map((item) => {
        const dish = dishes.find((d) => d.id === item.dish_id);
        if (!dish) return null;
        return { ...dish, total_sold: item._sum.quantity };
      })
      .filter(Boolean);
  }
}
