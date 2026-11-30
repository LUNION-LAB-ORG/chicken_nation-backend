import { BadRequestException, Injectable, NotFoundException, Logger } from '@nestjs/common';
import { EntityStatus, News, NewsOfferType, NewsPlacement, Prisma } from '@prisma/client';
import { PrismaService } from 'src/database/services/prisma.service';
import { S3Service } from 'src/s3/s3.service';
import { CreateNewsDto } from '../dtos/create-news.dto';
import { UpdateNewsDto } from '../dtos/update-news.dto';
import { NewsQueryDto } from '../dtos/news-query.dto';
import {
    NouveauteLue,
    liensDeLOffre,
    lireCouleur,
    pastilleCodePromo,
    pastilleOffreLivraison,
} from '../a-la-une.rules';
import { ALaUneService, NOUVEAUTE_VITRINE_INCLUDE } from './a-la-une.service';

/** Images d'une nouveauté, par champ du formulaire. */
export interface ImagesNouveaute {
    image?: Express.Multer.File;
    illustration?: Express.Multer.File;
    popupImage?: Express.Multer.File;
}

@Injectable()
export class NewsService {
    private readonly logger = new Logger(NewsService.name);

    constructor(
        private prisma: PrismaService,
        private readonly s3service: S3Service,
        private readonly aLaUne: ALaUneService,
    ) { }

    /** Envoie une image de nouveauté ; rend sa clé, ou rien sans fichier. */
    private async envoyerImage(fichier?: Express.Multer.File): Promise<string | undefined> {
        if (!fichier) return undefined;
        const result = await this.s3service.uploadFile({
            buffer: fichier.buffer,
            path: 'chicken-nation/news',
            originalname: fichier.originalname,
            mimetype: fichier.mimetype,
        });
        return result?.key;
    }

    /**
     * Image d'une nouveauté à la mise à jour : la nouvelle si un fichier est
     * envoyé (l'ancienne est supprimée du stockage), rien si on la retire,
     * sinon celle déjà enregistrée.
     */
    private async remplacerImage(
        actuelle: string | null,
        fichier?: Express.Multer.File,
        retirer = false,
    ): Promise<string | null> {
        if (!fichier && !retirer) return actuelle;
        const nouvelle = fichier ? ((await this.envoyerImage(fichier)) ?? null) : null;
        if (actuelle && actuelle !== nouvelle) await this.s3service.deleteFile(actuelle);
        return nouvelle;
    }

    /**
     * « À LA UNE » (30/11) : ce que la nouveauté garde de l'offre annoncée, des
     * endroits où s'afficher, de sa période et de sa cible. Un champ absent du
     * formulaire garde la valeur déjà enregistrée ; un champ vidé l'efface.
     *
     * Un code promo ne s'annonce que s'il est marqué « public » : la vitrine ne
     * doit jamais montrer un coupon du CRM ou un code réservé.
     */
    private async donneesMiseEnAvant(dto: CreateNewsDto | UpdateNewsDto, existante?: News) {
        const garde = <T>(recu: T | undefined, enBase: T | undefined, defaut: T): T =>
            recu !== undefined ? recu : enBase !== undefined ? enBase : defaut;

        const offerType = dto.offerType ?? existante?.offerType ?? NewsOfferType.NONE;
        const liens = liensDeLOffre(offerType, {
            promoCodeId: garde(dto.promoCodeId, existante?.promoCodeId, null),
            deliveryOfferId: garde(dto.deliveryOfferId, existante?.deliveryOfferId, null),
        });

        if (offerType === NewsOfferType.PROMO_CODE) {
            if (!liens.promoCodeId) throw new BadRequestException('Choisissez le code promo à annoncer.');
            const code = await this.prisma.promoCode.findUnique({
                where: { id: liens.promoCodeId },
                select: { is_public: true, entity_status: true },
            });
            if (!code || code.entity_status === EntityStatus.DELETED) {
                throw new BadRequestException('Code promo introuvable.');
            }
            if (!code.is_public) {
                throw new BadRequestException(
                    "Ce code promo n'est pas à publier. Cochez « Publier sur l'appli et le site » dans « Codes promo » avant de l'annoncer.",
                );
            }
        }
        if (offerType === NewsOfferType.DELIVERY_OFFER) {
            if (!liens.deliveryOfferId) throw new BadRequestException("Choisissez l'offre de livraison à annoncer.");
            const offre = await this.prisma.deliveryOffer.findUnique({
                where: { id: liens.deliveryOfferId },
                select: { entity_status: true },
            });
            if (!offre || offre.entity_status === EntityStatus.DELETED) {
                throw new BadRequestException('Offre de livraison introuvable.');
            }
        }

        const date = (recue: string | null | undefined, enBase: Date | null | undefined): Date | null =>
            recue === undefined ? (enBase ?? null) : recue ? new Date(recue) : null;
        const startsAt = date(dto.startsAt, existante?.startsAt);
        const endsAt = date(dto.endsAt, existante?.endsAt);
        if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
            throw new BadRequestException('La fin doit être après le début.');
        }

        const placements = dto.placements ?? existante?.placements ?? [NewsPlacement.BANNER];
        if (placements.length === 0) {
            throw new BadRequestException("Choisissez au moins un endroit où l'afficher.");
        }

        const couleur = (recue: string | null | undefined, enBase: string | null | undefined): string | null =>
            recue === undefined ? (enBase ?? null) : lireCouleur(recue);

        return {
            offerType,
            ...liens,
            placements,
            buttonLabel: garde(dto.buttonLabel, existante?.buttonLabel, null),
            startsAt,
            endsAt,
            audiences: dto.audiences ?? existante?.audiences ?? [],
            backgroundColor: couleur(dto.backgroundColor, existante?.backgroundColor),
            textColor: couleur(dto.textColor, existante?.textColor),
        };
    }

    /**
     * Pour le back-office : chaque nouveauté avec ce qu'elle annonce et son
     * état d'affichage (`a_l_affiche`, `fin`), lus par les mêmes règles que
     * l'appli. `pastille` : le texte court de l'offre (« −20 % »).
     */
    private async avecAffichage<T extends NouveauteLue>(nouveautes: T[]) {
        const affichage = await this.aLaUne.affichage(nouveautes);
        return nouveautes.map((n) => {
            const mise = affichage.get(n.id) ?? null;
            const { promoCode, deliveryOffer, ...reste } = n;
            return {
                ...reste,
                promoCode: promoCode
                    ? {
                          id: promoCode.id,
                          code: promoCode.code,
                          is_public: promoCode.is_public,
                          is_active: promoCode.is_active,
                          start_date: promoCode.start_date,
                          expiration_date: promoCode.expiration_date,
                          pastille: pastilleCodePromo(promoCode),
                      }
                    : null,
                deliveryOffer: deliveryOffer
                    ? {
                          id: deliveryOffer.id,
                          name: deliveryOffer.name,
                          is_active: deliveryOffer.is_active,
                          start_date: deliveryOffer.start_date,
                          expiration_date: deliveryOffer.expiration_date,
                          pastille: pastilleOffreLivraison(deliveryOffer),
                      }
                    : null,
                a_l_affiche: mise !== null,
                fin: mise?.fin ?? null,
                pastille: mise?.offre?.pastille ?? null,
            };
        });
    }

    /**
     * Les offres qu'une nouveauté peut annoncer (30/11) : codes promo PUBLICS
     * et offres de livraison non terminés, jeu ouvert, plats en promotion.
     * Lue avec le droit Marketing : l'écran des Nouveautés n'a pas à ouvrir
     * les écrans de Fidélisation.
     */
    async offresAnnoncables() {
        const maintenant = new Date();
        const [codes, livraisons, jeu, plats] = await Promise.all([
            this.prisma.promoCode.findMany({
                where: {
                    is_public: true,
                    entity_status: EntityStatus.ACTIVE,
                    expiration_date: { gte: maintenant },
                },
                orderBy: { expiration_date: 'asc' },
                select: {
                    id: true, code: true, description: true, is_active: true,
                    discount_type: true, discount_value: true, start_date: true, expiration_date: true,
                },
            }),
            this.prisma.deliveryOffer.findMany({
                where: { entity_status: EntityStatus.ACTIVE, expiration_date: { gte: maintenant } },
                orderBy: { expiration_date: 'asc' },
                select: {
                    id: true, name: true, is_active: true, type: true, value: true, price_tiers: true,
                    channel: true, start_date: true, expiration_date: true,
                },
            }),
            this.aLaUne.jeuOuvert(maintenant),
            this.prisma.dish.count({ where: { is_promotion: true, promotion_price: { not: null }, entity_status: EntityStatus.ACTIVE } }),
        ]);
        return {
            codes: codes.map((c) => ({
                id: c.id,
                code: c.code,
                description: c.description,
                actif: c.is_active,
                pastille: pastilleCodePromo(c),
                debut: c.start_date,
                fin: c.expiration_date,
            })),
            livraisons: livraisons.map((o) => ({
                id: o.id,
                nom: o.name,
                actif: o.is_active,
                // Une offre « Call center uniquement » ne s'affiche ni dans l'appli ni sur le site.
                visible_clients: o.channel !== 'CALL_CENTER',
                pastille: pastilleOffreLivraison(o),
                debut: o.start_date,
                fin: o.expiration_date,
            })),
            jeu: jeu ? { id: jeu.id, titre: jeu.title, fin: jeu.ends_at } : null,
            plats_en_promotion: plats,
        };
    }

    /**
     * Créer une nouvelle news (backoffice)
     */
    async create(createDto: CreateNewsDto, images: ImagesNouveaute = {}) {
        // Contrôlée avant l'envoi des images : un refus ne laisse aucun fichier.
        const miseEnAvant = await this.donneesMiseEnAvant(createDto);
        const imageUrl = await this.envoyerImage(images.image);
        const illustrationUrl = await this.envoyerImage(images.illustration);
        const popupImageUrl = await this.envoyerImage(images.popupImage);

        const news = await this.prisma.news.create({
            data: {
                title: createDto.title,
                content: createDto.content,
                imageUrl,
                illustrationUrl,
                popupImageUrl,
                link: createDto.link,
                isActive: createDto.isActive ?? true,
                ...miseEnAvant,
            },
        });
        this.aLaUne.invalider();

        this.logger.log(`Nouveauté créée : ${news.id} - ${news.title}`);

        return {
            success: true,
            message: 'Nouveauté créée avec succès',
            data: news,
        };
    }

    /**
     * Liste de toutes les news (backoffice)
     */
    async findAll(query: NewsQueryDto) {
        const { page = 1, limit = 10, search, isActive } = query;
        const skip = (page - 1) * limit;

        const where: Prisma.NewsWhereInput = {};

        if (typeof isActive === 'boolean') {
            where.isActive = isActive;
        }

        if (search) {
            where.OR = [
                { title: { contains: search, mode: 'insensitive' } },
                { content: { contains: search, mode: 'insensitive' } },
            ];
        }

        const [news, total] = await Promise.all([
            this.prisma.news.findMany({
                where,
                skip,
                take: limit,
                orderBy: { createdAt: 'desc' },
                include: NOUVEAUTE_VITRINE_INCLUDE,
            }),
            this.prisma.news.count({ where }),
        ]);

        return {
            data: await this.avecAffichage(news),
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
        };
    }

    /**
     * Liste des news actives (app mobile)
     */
    async findAllActive(query: NewsQueryDto) {
        const { page = 1, limit = 10 } = query;
        const skip = (page - 1) * limit;

        // Les applis déjà installées lisent cette route pour leurs bannières
        // d'accueil (30/11) : elles ne reçoivent que les nouveautés à afficher
        // en bannière, à l'affiche à cet instant (une offre finie éteint la
        // sienne). Mêmes champs qu'avant ; l'offre liée n'est pas jointe.
        const bannieres = await this.aLaUne.bannieres();
        const total = bannieres.length;
        const news = bannieres.slice(skip, skip + limit).map(({ promoCode, deliveryOffer, ...nouveaute }) => {
            void promoCode;
            void deliveryOffer;
            return nouveaute;
        });

        return {
            data: news,
            meta: {
                total,
                page,
                limit,
                totalPages: Math.ceil(total / limit),
            },
        };
    }

    /**
     * Récupérer une news par ID
     */
    async findOne(id: string) {
        const news = await this.prisma.news.findUnique({
            where: { id },
        });

        if (!news) {
            throw new NotFoundException('Nouveauté non trouvée');
        }

        return news;
    }

    /**
     * Mettre à jour une news
     */
    async update(id: string, updateDto: UpdateNewsDto, images: ImagesNouveaute = {}) {
        const existingNews = await this.findOne(id);
        const miseEnAvant = await this.donneesMiseEnAvant(updateDto, existingNews);

        const imageUrl = await this.remplacerImage(existingNews.imageUrl, images.image, updateDto.removeImage);
        const illustrationUrl = await this.remplacerImage(
            existingNews.illustrationUrl,
            images.illustration,
            updateDto.removeIllustration,
        );
        const popupImageUrl = await this.remplacerImage(
            existingNews.popupImageUrl,
            images.popupImage,
            updateDto.removePopupImage,
        );

        const updatedNews = await this.prisma.news.update({
            where: { id },
            data: {
                title: updateDto.title,
                content: updateDto.content,
                imageUrl,
                illustrationUrl,
                popupImageUrl,
                link: updateDto.link,
                isActive: updateDto.isActive,
                ...miseEnAvant,
            },
        });
        this.aLaUne.invalider();

        this.logger.log(`Nouveauté mise à jour : ${id} - ${updatedNews.title}`);

        return {
            success: true,
            message: 'Nouveauté mise à jour avec succès',
            data: updatedNews,
        };
    }

    /**
     * Supprimer une news
     */
    async remove(id: string) {
        const news = await this.findOne(id);

        await this.prisma.news.delete({
            where: { id },
        });
        this.aLaUne.invalider();

        // Supprimer les images associées
        for (const cle of [news.imageUrl, news.illustrationUrl, news.popupImageUrl]) {
            if (cle) await this.s3service.deleteFile(cle);
        }

        this.logger.log(`Nouveauté supprimée : ${id} - ${news.title}`);

        return {
            success: true,
            message: 'Nouveauté supprimée avec succès',
        };
    }

    /**
     * Activer/Désactiver une news
     */
    async toggleActive(id: string) {
        const news = await this.findOne(id);

        const updatedNews = await this.prisma.news.update({
            where: { id },
            data: {
                isActive: !news.isActive,
            },
        });
        this.aLaUne.invalider();

        this.logger.log(
            `Nouveauté ${updatedNews.isActive ? 'activée' : 'désactivée'} : ${id}`,
        );

        return {
            success: true,
            message: `Nouveauté ${updatedNews.isActive ? 'activée' : 'désactivée'} avec succès`,
            data: updatedNews,
        };
    }

    /**
     * Statistiques des news
     */
    async getStats() {
        const [total, active, inactive] = await Promise.all([
            this.prisma.news.count(),
            this.prisma.news.count({ where: { isActive: true } }),
            this.prisma.news.count({ where: { isActive: false } }),
        ]);

        return {
            total,
            active,
            inactive,
        };
    }
}