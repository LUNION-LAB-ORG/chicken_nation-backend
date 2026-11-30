import { Controller, Get, Param, Req, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { Customer } from '@prisma/client';
import type { Request } from 'express';
import { JwtCustomerOptionalAuthGuard } from 'src/modules/auth/guards/jwt-customer-optional-auth.guard';
import { ALaUneService } from '../services/a-la-une.service';

/**
 * VITRINE « À LA UNE » (30/11), pour l'appli et le site : les mises en avant à
 * montrer à cet instant, avec l'offre annoncée, ses conditions et sa date de
 * fin. Client connecté : les offres réservées à son audience s'y ajoutent, les
 * codes qu'il a déjà utilisés en sortent. Invité : les offres ouvertes à tous.
 *
 * Volontairement hors de `NewsController` : celui-ci garde ses réponses en
 * mémoire par adresse, ce qui ne convient pas à une réponse propre au client.
 */
@ApiTags('À la une')
@Controller('marketing/a-la-une')
export class ALaUneController {
  constructor(private readonly aLaUne: ALaUneService) {}

  @Get()
  @UseGuards(JwtCustomerOptionalAuthGuard)
  @ApiOperation({ summary: "Mises en avant à montrer à cet instant (appli et site)" })
  liste(@Req() req: Request) {
    return this.aLaUne.vitrine(req.user as Customer | undefined);
  }

  @Get(':id')
  @UseGuards(JwtCustomerOptionalAuthGuard)
  @ApiOperation({ summary: "Une mise en avant, pour la page de l'offre" })
  une(@Req() req: Request, @Param('id') id: string) {
    return this.aLaUne.une(id, req.user as Customer | undefined);
  }
}
