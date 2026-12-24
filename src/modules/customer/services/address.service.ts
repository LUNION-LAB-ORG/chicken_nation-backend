import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Customer, EntityStatus } from '@prisma/client';
import type { Request } from 'express';
import { PrismaService } from 'src/database/services/prisma.service';
import { CreateAddressDto } from 'src/modules/customer/dto/create-address.dto';
import { UpdateAddressDto } from 'src/modules/customer/dto/update-address.dto';
import { champsAdresseModifiables, refusPointAdresse } from 'src/modules/customer/adresse-par-personnel.rules';

@Injectable()
export class AddressService {
  constructor(private prisma: PrismaService) { }

  async create(req: Request, createAddressDto: CreateAddressDto) {
    const customer = req.user as Customer;

    return this.prisma.address.create({
      data: {
        ...createAddressDto,
        customer_id: customer.id,
      },
    });
  }

  async findAll() {
    return this.prisma.address.findMany({
      include: {
        customer: true,
      },
      orderBy: {
        created_at: 'desc',
      },
    });
  }

  async findOne(id: string) {
    const address = await this.prisma.address.findUnique({
      where: { id },
      include: {
        customer: true,
      },
    });

    if (!address) {
      throw new NotFoundException(`Address with ID ${id} not found`);
    }

    return address;
  }

  async findByCustomer(customerId: string) {
    return this.prisma.address.findMany({
      where: {
        customer_id: customerId,
      },
      orderBy: {
        created_at: 'desc',
      },
    });
  }

  /**
   * ⚠️ FAILLE CORRIGEE : `req` était reçu mais JAMAIS utilisé. Tout client
   * authentifié modifiait l'adresse de livraison d'un autre en connaissant son
   * identifiant, et pouvait ainsi détourner une livraison.
   *
   * L'écriture est désormais CONDITIONNEE au propriétaire dans le `where` :
   * c'est la base qui tranche, en une seule requête, sans fenêtre entre la
   * vérification et l'écriture.
   */
  async update(req: Request, id: string, updateAddressDto: UpdateAddressDto) {
    const customerId = (req.user as { id?: string })?.id;
    const { count } = await this.prisma.address.updateMany({
      where: { id, customer_id: customerId },
      data: updateAddressDto,
    });
    if (count === 0) {
      throw new NotFoundException('Adresse introuvable');
    }
    return this.findOne(id);
  }

  /**
   * Correction d'une adresse par le PERSONNEL (le client s'est trompé de point).
   *
   * L'adresse doit appartenir au client de l'URL : la base le vérifie dans le
   * `where`, une adresse d'un autre client répond « introuvable ». Le point
   * final (reçu, ou gardé s'il n'est pas reçu) doit être en Côte d'Ivoire.
   *
   * Les commandes déjà passées gardent leur copie de l'adresse : seules les
   * prochaines profitent de la correction.
   */
  async modifierParPersonnel(customerId: string, id: string, corps: Record<string, unknown>) {
    const champs = champsAdresseModifiables(corps);
    if (champs.title !== undefined && !champs.title.trim()) {
      throw new BadRequestException("Le nom de l'adresse est obligatoire.");
    }
    if (champs.address !== undefined && !champs.address.trim()) {
      throw new BadRequestException("Le texte de l'adresse est obligatoire.");
    }

    const actuelle = await this.prisma.address.findFirst({
      where: { id, customer_id: customerId },
      select: { latitude: true, longitude: true },
    });
    if (!actuelle) {
      throw new NotFoundException('Adresse introuvable');
    }

    if (champs.latitude !== undefined || champs.longitude !== undefined) {
      const refus = refusPointAdresse(
        champs.latitude ?? actuelle.latitude,
        champs.longitude ?? actuelle.longitude,
      );
      if (refus) throw new BadRequestException(refus);
    }

    const { count } = await this.prisma.address.updateMany({
      where: { id, customer_id: customerId },
      data: { ...champs, updated_at: new Date() },
    });
    if (count === 0) {
      throw new NotFoundException('Adresse introuvable');
    }
    return this.prisma.address.findUnique({ where: { id } });
  }

  /**
   * Le personnel ajoute une adresse au client (24/12), au téléphone avec lui.
   * Mêmes contrôles qu'une correction : nom et texte requis, point en Côte
   * d'Ivoire. Les champs viennent d'une liste blanche, jamais le client visé.
   */
  async creerParPersonnel(customerId: string, corps: Record<string, unknown>) {
    const champs = champsAdresseModifiables(corps);
    if (!champs.title?.trim()) throw new BadRequestException("Le nom de l'adresse est obligatoire.");
    if (!champs.address?.trim()) throw new BadRequestException("Le texte de l'adresse est obligatoire.");
    const refus = refusPointAdresse(champs.latitude ?? NaN, champs.longitude ?? NaN);
    if (refus) throw new BadRequestException(refus);

    const client = await this.prisma.customer.findFirst({
      where: { id: customerId, entity_status: { not: EntityStatus.DELETED } },
      select: { id: true },
    });
    if (!client) throw new NotFoundException('Client introuvable');

    return this.prisma.address.create({
      data: {
        title: champs.title.trim(),
        address: champs.address.trim(),
        street: champs.street,
        city: champs.city,
        latitude: champs.latitude!,
        longitude: champs.longitude!,
        customer_id: customerId,
      },
    });
  }

  /** Le personnel supprime une adresse du client : seulement une des siennes. */
  supprimerParPersonnel(customerId: string, id: string) {
    return this.remove(id, customerId);
  }

  /**
   * ⚠️ FAILLE CORRIGEE : aucune vérification de propriétaire, sur une
   * suppression DEFINITIVE. Tout client authentifié effaçait irréversiblement
   * les adresses d'un autre.
   */
  async remove(id: string, customerId?: string) {
    if (customerId) {
      const { count } = await this.prisma.address.deleteMany({
        where: { id, customer_id: customerId },
      });
      if (count === 0) {
        throw new NotFoundException('Adresse introuvable');
      }
      return { id };
    }
    // Chemin PERSONNEL, déjà gardé par une permission au niveau de la route.
    await this.findOne(id);

    // Sinon, suppression définitive
    return this.prisma.address.delete({
      where: { id },
    });
  }
}