import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import {
  MOTIF_BLOCAGE_MAX,
  POINTS_PERSONNEL_MAX,
  SENS_POINTS,
  type SensPoints,
} from 'src/modules/customer/client-bloque.rules';

/** Bloquer un client : le motif est exigé (nettoyé et contrôlé dans le service). */
export class BloquerClientDto {
  @ApiProperty({ description: 'Pourquoi le client est bloqué', example: 'Commandes non récupérées à répétition' })
  @IsString()
  @MaxLength(MOTIF_BLOCAGE_MAX + 50)
  motif: string;
}

/** Les trois réglages que le client voit dans l'appli, rien d'autre (ni jeton push). */
export class NotificationsClientDto {
  @ApiPropertyOptional({ description: 'Notifications sur le téléphone (interrupteur général)' })
  @IsOptional()
  @IsBoolean()
  push?: boolean;

  @ApiPropertyOptional({ description: 'Suivi de commandes' })
  @IsOptional()
  @IsBoolean()
  system?: boolean;

  @ApiPropertyOptional({ description: 'Promotions et offres' })
  @IsOptional()
  @IsBoolean()
  promotions?: boolean;
}

/** Ajouter ou retirer des points de fidélité, avec un motif. */
export class PointsClientDto {
  @ApiProperty({ enum: SENS_POINTS })
  @IsIn(SENS_POINTS as unknown as string[])
  sens: SensPoints;

  @ApiProperty({ example: 50 })
  @IsInt({ message: 'Nombre de points entier attendu' })
  @Min(1, { message: 'Au moins 1 point' })
  @Max(POINTS_PERSONNEL_MAX, { message: `Au plus ${POINTS_PERSONNEL_MAX} points à la fois` })
  points: number;

  @ApiProperty({ example: 'Geste commercial après un retard' })
  @IsString()
  @MaxLength(MOTIF_BLOCAGE_MAX + 50)
  motif: string;
}
