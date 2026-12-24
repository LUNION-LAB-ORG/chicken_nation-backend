import { DishAudience } from '@prisma/client';
import {
  MESSAGE_MENUS_ETUDIANTS,
  estMenuEtudiant,
  idsMenusEtudiants,
  partRemisable,
  rienDeRemisable,
} from './menus-etudiants.rules';
import { OrderV2Helper } from './orderv2.helper';

const BURGER = 'plat-burger';
const MENU_ETUDIANT = 'plat-menu-etudiant';

describe('menus étudiants et réductions : règles', () => {
  it('un menu étudiant est un plat dont le public contient ETUDIANT', () => {
    expect(estMenuEtudiant({ audiences: [DishAudience.ETUDIANT] })).toBe(true);
    expect(estMenuEtudiant({ audiences: [DishAudience.ETUDIANT, DishAudience.STANDARD] })).toBe(true);
    expect(estMenuEtudiant({ audiences: [DishAudience.VIP] })).toBe(false);
    expect(estMenuEtudiant({ audiences: [] })).toBe(false);
    expect(estMenuEtudiant({})).toBe(false);
    expect(estMenuEtudiant(null)).toBe(false);
  });

  it('retrouve les menus étudiants parmi les plats chargés', () => {
    const ids = idsMenusEtudiants([
      { id: BURGER, audiences: [] },
      { id: MENU_ETUDIANT, audiences: [DishAudience.ETUDIANT] },
    ]);
    expect([...ids]).toEqual([MENU_ETUDIANT]);
  });

  it('panier mixte : la réduction porte sur le reste, suppléments du menu étudiant compris dans ce qui est écarté', () => {
    const part = partRemisable({
      netAmount: 6500,
      lignes: [
        { dish_id: BURGER, total: 4000 },
        { dish_id: MENU_ETUDIANT, total: 2500 }, // 2 000 F + 500 F de supplément
      ],
      assiette: [
        { dish_id: BURGER, quantity: 1, price: 4000 },
        { dish_id: MENU_ETUDIANT, quantity: 1, price: 2000 },
      ],
      menusEtudiants: new Set([MENU_ETUDIANT]),
    });
    expect(part).toEqual({
      montant: 4000,
      assiette: [{ dish_id: BURGER, quantity: 1, price: 4000 }],
      menusEtudiants: 1,
    });
    expect(rienDeRemisable(part)).toBe(false);
  });

  it('panier sans menu étudiant : rien ne change', () => {
    const assiette = [{ dish_id: BURGER, quantity: 2, price: 4000 }];
    const part = partRemisable({
      netAmount: 8000,
      lignes: [{ dish_id: BURGER, total: 8000 }],
      assiette,
      menusEtudiants: new Set(),
    });
    expect(part).toEqual({ montant: 8000, assiette, menusEtudiants: 0 });
    expect(rienDeRemisable(part)).toBe(false);
  });

  it('panier fait seulement de menus étudiants : rien à remiser', () => {
    const part = partRemisable({
      netAmount: 4000,
      lignes: [{ dish_id: MENU_ETUDIANT, total: 4000 }],
      assiette: [{ dish_id: MENU_ETUDIANT, quantity: 2, price: 2000 }],
      menusEtudiants: new Set([MENU_ETUDIANT]),
    });
    expect(part).toEqual({ montant: 0, assiette: [], menusEtudiants: 1 });
    expect(rienDeRemisable(part)).toBe(true);
  });

  it('jamais négatif, sans reste de virgule', () => {
    const part = partRemisable({
      netAmount: 3000.1,
      lignes: [
        { dish_id: BURGER, total: 1000.1 },
        { dish_id: MENU_ETUDIANT, total: 2000 },
      ],
      assiette: [],
      menusEtudiants: new Set([MENU_ETUDIANT]),
    });
    expect(part.montant).toBe(1000.1);
    expect(
      partRemisable({
        netAmount: 100,
        lignes: [{ dish_id: MENU_ETUDIANT, total: 2000 }],
        assiette: [],
        menusEtudiants: new Set([MENU_ETUDIANT]),
      }).montant,
    ).toBe(0);
  });
});

describe("appli et site : code sur un panier de menus étudiants seulement", () => {
  it('refusé en clair, au lieu d’être ignoré sans un mot', async () => {
    const helper = Object.create(OrderV2Helper.prototype) as OrderV2Helper;
    await expect(helper.applyPromoCode('BIENVENUE20', 'client-1', 0, [], 1)).rejects.toThrow(MESSAGE_MENUS_ETUDIANTS);
    // Sans code : rien à refuser.
    await expect(helper.applyPromoCode(undefined, 'client-1', 0, [], 1)).resolves.toEqual({ discount: 0, type: null });
  });
});
