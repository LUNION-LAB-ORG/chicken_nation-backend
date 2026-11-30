import { ApiPropertyOptional, PartialType } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional } from 'class-validator';
import { CreateNewsDto } from './create-news.dto';

const coche = ({ value }: { value: unknown }) => value === 'true' || value === true;

export class UpdateNewsDto extends PartialType(CreateNewsDto) {
  @ApiPropertyOptional({ description: 'Retirer la bannière' })
  @IsOptional()
  @IsBoolean()
  @Transform(coche)
  removeImage?: boolean;

  @ApiPropertyOptional({ description: "Retirer l'illustration de la page de l'offre" })
  @IsOptional()
  @IsBoolean()
  @Transform(coche)
  removeIllustration?: boolean;

  @ApiPropertyOptional({ description: "Retirer l'image de la fenêtre d'annonce" })
  @IsOptional()
  @IsBoolean()
  @Transform(coche)
  removePopupImage?: boolean;
}
