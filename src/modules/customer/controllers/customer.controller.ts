import {
  Body,
  Controller,
  Delete,
  Get,
  Inject,
  Param,
  Patch,
  Post,
  Query,
  Req,
  Res,
  HttpStatus,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { CustomerService } from 'src/modules/customer/services/customer.service';
import { CreateCustomerDto } from 'src/modules/customer/dto/create-customer.dto';
import { UpdateCustomerDto } from 'src/modules/customer/dto/update-customer.dto';
import { AdminUpdateCustomerDto } from 'src/modules/customer/dto/admin-update-customer.dto';
import type { Request, Response } from 'express';
import { JwtAuthGuard } from 'src/modules/auth/guards/jwt-auth.guard';
import { CustomerQueryDto } from 'src/modules/customer/dto/customer-query.dto';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { JwtCustomerAuthGuard } from 'src/modules/auth/guards/jwt-customer-auth.guard';
import { CacheTTL, CACHE_MANAGER } from '@nestjs/cache-manager';
import { Cache } from 'cache-manager';
import { UserScopedCacheInterceptor } from 'src/modules/order/interceptors/user-scoped-cache.interceptor';
import { RestaurantQueryScopeGuard } from 'src/common/guards/restaurant-query-scope.guard';
import { UserPermissionsGuard } from 'src/modules/auth/guards/user-permissions.guard';
import { RequirePermission } from 'src/modules/auth/decorators/user-require-permission';
import { Modules } from 'src/modules/auth/enums/module-enum';
import { Action } from 'src/modules/auth/enums/action.enum';
import { NotificationSettingService } from '../services/notification-setting.service';
import { UpdateNotificationSettingDto } from '../dto/update-notification-setting.dto';
import { Customer, User } from '@prisma/client';
import { resolveRestaurantScope } from 'src/modules/order/helpers/restaurant-scope.helper';
import { AddressService } from 'src/modules/customer/services/address.service';
import { UpdateAddressDto } from 'src/modules/customer/dto/update-address.dto';
import { clesCacheFicheClient } from 'src/modules/customer/adresse-par-personnel.rules';

@ApiTags('Customers')
@ApiBearerAuth()
@Controller('customer')
@UseInterceptors(UserScopedCacheInterceptor)
export class CustomerController {
  constructor(private readonly customerService: CustomerService,
    private readonly notificationSettingService: NotificationSettingService,
    @Inject(CACHE_MANAGER) private readonly cacheManager: Cache,
    private readonly addressService: AddressService,
  ) { }

  // CREATE CUSTOMER
  @Post()
  @UseGuards(JwtAuthGuard, UserPermissionsGuard)
  @RequirePermission(Modules.CLIENTS, Action.CREATE)
  @UseInterceptors(FileInterceptor('image'))
  @ApiOperation({ summary: "Création d'un nouveau client" })
  async create(
    @Body() createCustomerDto: CreateCustomerDto,
    @UploadedFile() image: Express.Multer.File,
  ) {
    return this.customerService.create(createCustomerDto, image);
  }

  @Get()
  @UseGuards(JwtAuthGuard, UserPermissionsGuard, RestaurantQueryScopeGuard)
  @RequirePermission(Modules.CLIENTS, Action.READ)
  @CacheTTL(5 * 60 * 1000)
  @ApiOperation({ summary: 'Récupération de tous les clients' })
  findAll(@Query() query: CustomerQueryDto) {
    return this.customerService.findAll(query);
  }

  // EXPORT EXCEL — déclaré AVANT @Get(':id') pour que la route statique gagne.
  // ⚠️ EXPORT et non READ : en READ, un rôle en simple consultation (Marketing)
  // téléchargeait tout le fichier clients. Les rôles qui exportaient déjà ont
  // reçu CLIENTS EXPORT. Cloisonné au restaurant du compte comme la liste.
  @Get('export')
  @UseGuards(JwtAuthGuard, UserPermissionsGuard, RestaurantQueryScopeGuard)
  @RequirePermission(Modules.CLIENTS, Action.EXPORT)
  @ApiOperation({ summary: 'Exporter les clients (Excel) selon les filtres courants' })
  async exportCustomers(@Query() query: CustomerQueryDto, @Res() res: Response) {
    const { buffer, filename } =
      await this.customerService.exportCustomersToExcel(query);
    res.setHeader(
      'Content-Type',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Content-Length', buffer.byteLength);
    res.status(HttpStatus.OK).send(buffer);
  }

  @Get('/detail')
  @UseGuards(JwtCustomerAuthGuard)
  @ApiOperation({ summary: 'Obtenir le détail d un client' })
  detail(@Req() req: Request) {
    return this.customerService.detail(req);
  }

  @Patch('notification-setting')
  @UseGuards(JwtCustomerAuthGuard)
  @ApiOperation({ summary: 'Mettre à jour les paramètres de notification' })
  updateNotificationSetting(@Req() req: Request, @Body() dto: UpdateNotificationSettingDto) {
    const id = (req.user as Customer).id;
    return this.notificationSettingService.update(id, dto);
  }

  @Get(':id')
  @UseGuards(JwtAuthGuard, UserPermissionsGuard)
  @RequirePermission(Modules.CLIENTS, Action.READ)
  @CacheTTL(2 * 60 * 1000)
  @ApiOperation({ summary: 'Obtenir un client par ID' })
  findOne(@Req() req: Request, @Param('id') id: string) {
    // Personnel de restaurant (manager, caissier…) : la fiche ne montre que les
    // commandes et les avis de SON restaurant, comme la liste. Le cache est
    // déjà séparé par restaurant (UserScopedCacheInterceptor sur la classe).
    return this.customerService.findOne(id, resolveRestaurantScope(req.user as User));
  }

  @Patch()
  @UseGuards(JwtCustomerAuthGuard)
  @UseInterceptors(FileInterceptor('image'))
  @ApiOperation({ summary: 'Mettre à jour un client' })
  async update(
    @Req() req: Request,
    @Body() updateCustomerDto: UpdateCustomerDto,
    @UploadedFile() image: Express.Multer.File,
  ) {
    return this.customerService.update(req, updateCustomerDto, image);
  }

  // ⚠️ Route sans aucune garde, vérifiée joignable en production sans jeton.
  @UseGuards(JwtAuthGuard, UserPermissionsGuard)
  @RequirePermission(Modules.CLIENTS, Action.READ)
  @Get('phone/:phone')
  @ApiOperation({ summary: 'Obtenir un client par numéro de téléphone' })
  findByPhone(@Param('phone') phone: string) {
    return this.customerService.findByPhone(phone);
  }

  /**
   * ⚠️ FAILLE CRITIQUE CORRIGEE : l'identifiant venait de l'URL, jamais du
   * jeton. Tout client authentifié supprimait le compte d'un AUTRE en appelant
   * cette route avec son identifiant : statut DELETED, téléphone suffixé,
   * historique, points de fidélité et Carte Nation perdus, impossibilité de se
   * reconnecter. Les identifiants clients étaient énumérables publiquement par
   * les avis.
   *
   * Le paramètre d'URL est conservé pour ne pas casser l'application, mais il
   * est désormais IGNORE : seul le jeton fait foi. La suppression par le
   * personnel reste sur `DELETE /customer/admin/:id`, dûment gardée.
   */
  @Delete(':id')
  @UseGuards(JwtCustomerAuthGuard)
  @ApiOperation({ summary: 'Supprimer son propre compte' })
  remove(@Req() req: Request) {
    return this.customerService.remove((req.user as Customer).id);
  }

  @Patch('admin/:id')
  @UseGuards(JwtAuthGuard, UserPermissionsGuard)
  @RequirePermission(Modules.CLIENTS, Action.UPDATE)
  @ApiOperation({ summary: "Modifier les infos d'un client (admin uniquement)" })
  async adminUpdate(
    @Req() req: Request,
    @Param('id') id: string,
    @Body() dto: AdminUpdateCustomerDto,
  ) {
    const result = await this.customerService.adminUpdate(id, dto);
    await this.oublierFicheEnCache(id, req.user as User);
    return result;
  }

  /**
   * Le personnel corrige une adresse du client : le client s'est trompé de
   * point, et le livreur comme Turbo suivent le point.
   *
   * Mêmes droits que « Modifier la fiche » (administrateur et call center).
   * Les commandes déjà passées gardent leur adresse. Journal d'audit : posé
   * par l'intercepteur global, comme toute écriture du personnel.
   */
  @Patch('admin/:id/addresses/:addressId')
  @UseGuards(JwtAuthGuard, UserPermissionsGuard)
  @RequirePermission(Modules.CLIENTS, Action.UPDATE)
  @ApiOperation({ summary: "Corriger une adresse d'un client (personnel)" })
  async modifierAdresse(
    @Req() req: Request,
    @Param('id') id: string,
    @Param('addressId') addressId: string,
    @Body() dto: UpdateAddressDto,
  ) {
    const adresse = await this.addressService.modifierParPersonnel(
      id,
      addressId,
      dto as unknown as Record<string, unknown>,
    );
    await this.oublierFicheEnCache(id, req.user as User);
    return adresse;
  }

  /**
   * Efface la fiche gardée en cache (GET /customer/:id, 2 min) pour que le
   * back-office relise la version modifiée. L'entrée porte le scope de qui l'a
   * lue : effacer l'URL seule ne touchait rien.
   */
  private async oublierFicheEnCache(customerId: string, auteur: User | undefined) {
    await Promise.all(
      clesCacheFicheClient(customerId, auteur ?? undefined).map((cle) =>
        this.cacheManager.del(cle).catch(() => undefined),
      ),
    );
  }

  @Delete('admin/:id')
  @UseGuards(JwtAuthGuard, UserPermissionsGuard)
  @RequirePermission(Modules.CLIENTS, Action.DELETE)
  @ApiOperation({ summary: 'Supprimer un client (admin uniquement)' })
  adminRemove(@Param('id') id: string) {
    return this.customerService.remove(id);
  }
}
