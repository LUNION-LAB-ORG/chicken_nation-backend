import {
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  MaxLength,
} from 'class-validator';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { DishAudience, NewsOfferType, NewsPlacement } from '@prisma/client';
import { lireAudiences } from 'src/modules/menu/utils/dish-audience.util';
import { lireEmplacements } from '../a-la-une.rules';

/**
 * Le formulaire arrive en `multipart/form-data` (image jointe) : tout est du
 * texte. Un champ vidé arrive en chaîne vide et vaut « rien » (`null`), un
 * champ absent ne change rien à une nouveauté déjà enregistrée.
 */
const videEnNul = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? (value.trim() === '' ? null : value.trim()) : value;

/** Liste envoyée en texte « A,B », en JSON ou en champs répétés. */
const enListe = (value: unknown): unknown => {
  if (typeof value !== 'string') return value;
  const texte = value.trim();
  if (texte.startsWith('[')) {
    try {
      return JSON.parse(texte);
    } catch {
      return [];
    }
  }
  return texte ? texte.split(',').map((v) => v.trim()) : [];
};

export class CreateNewsDto {
  @ApiProperty({ description: 'Titre de la nouveauté', example: 'Nouvelle offre étudiante' })
  @IsString()
  @IsNotEmpty({ message: 'Le titre est requis' })
  @MaxLength(255)
  @Transform(({ value }) => value.trim())
  title: string;

  @ApiPropertyOptional({ description: 'Contenu de la nouveauté', example: 'Profitez de -20% sur tous nos menus...' })
  @IsString()
  @IsOptional()
  @Transform(({ value }) => (value ? value.trim() : value))
  content?: string;

  @ApiPropertyOptional({ description: 'Lien externe ou deeplink', example: 'https://example.com/promo' })
  @IsString()
  @IsOptional()
  @Transform(({ value }) => (value ? value.trim() : value))
  link?: string;

  @ApiPropertyOptional({ description: 'Statut de publication', example: true })
  @IsBoolean()
  @IsOptional()
  @Transform(({ value }) => value === 'true' || value === true)
  isActive?: boolean = true;

  // ── « À la une » (30/11) : l'offre annoncée et les endroits où l'afficher ──

  @ApiPropertyOptional({ description: 'Offre annoncée', enum: NewsOfferType, default: NewsOfferType.NONE })
  @IsOptional()
  @IsEnum(NewsOfferType, { message: "Type d'offre inconnu" })
  @Transform(videEnNul)
  offerType?: NewsOfferType | null;

  @ApiPropertyOptional({ description: 'Code promo annoncé (offerType = PROMO_CODE). Il doit être marqué « public ».' })
  @IsOptional()
  @IsUUID('all', { message: 'Code promo invalide' })
  @Transform(videEnNul)
  promoCodeId?: string | null;

  @ApiPropertyOptional({ description: 'Offre de livraison annoncée (offerType = DELIVERY_OFFER)' })
  @IsOptional()
  @IsUUID('all', { message: 'Offre de livraison invalide' })
  @Transform(videEnNul)
  deliveryOfferId?: string | null;

  @ApiPropertyOptional({ description: "Où l'afficher", enum: NewsPlacement, isArray: true })
  @IsOptional()
  @IsArray()
  @IsEnum(NewsPlacement, { each: true })
  @Transform(({ value }) => lireEmplacements(value))
  placements?: NewsPlacement[];

  @ApiPropertyOptional({ description: "Texte du bouton ; vide : « Voir l'offre »" })
  @IsOptional()
  @IsString()
  @MaxLength(40, { message: 'Le texte du bouton ne dépasse pas 40 caractères' })
  @Transform(videEnNul)
  buttonLabel?: string | null;

  @ApiPropertyOptional({ description: "Début de l'annonce (facultatif)" })
  @IsOptional()
  @IsDateString({}, { message: 'Date de début invalide' })
  @Transform(videEnNul)
  startsAt?: string | null;

  @ApiPropertyOptional({ description: "Fin de l'annonce (facultatif). Avec une offre datée, la fin de l'offre vaut aussi." })
  @IsOptional()
  @IsDateString({}, { message: 'Date de fin invalide' })
  @Transform(videEnNul)
  endsAt?: string | null;

  @ApiPropertyOptional({ description: 'Clients visés (vide : tout le monde)', enum: DishAudience, isArray: true })
  @IsOptional()
  @IsArray()
  @IsEnum(DishAudience, { each: true })
  @Transform(({ value }) => (value === undefined || value === null ? undefined : lireAudiences(enListe(value))))
  audiences?: DishAudience[];

  @ApiPropertyOptional({ description: 'Couleur de fond de la carte sans image, « #RRGGBB »' })
  @IsOptional()
  @IsString()
  @Transform(videEnNul)
  backgroundColor?: string | null;

  @ApiPropertyOptional({ description: 'Couleur du texte de la carte sans image, « #RRGGBB »' })
  @IsOptional()
  @IsString()
  @Transform(videEnNul)
  textColor?: string | null;
}
