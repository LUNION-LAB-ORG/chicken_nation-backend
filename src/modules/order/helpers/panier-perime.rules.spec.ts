import { messagePanierPerime, panierPerime } from './panier-perime.rules';

describe('Panier payable le jour même (panierPerime)', () => {
  it('accepte un panier préparé le matin et payé le soir', () => {
    expect(panierPerime(new Date('2026-12-16T08:00:00Z'), new Date('2026-12-16T23:59:00Z'))).toBe(false);
  });

  it('refuse un panier de la veille, même à dix minutes de minuit', () => {
    expect(panierPerime(new Date('2026-12-15T23:55:00Z'), new Date('2026-12-16T00:05:00Z'))).toBe(true);
  });

  it('refuse le panier du 27/09 payé le 16/12 (ORD-260927-81402)', () => {
    expect(panierPerime(new Date('2026-09-27T12:36:00Z'), new Date('2026-12-16T19:53:00Z'))).toBe(true);
  });
});

describe('messagePanierPerime', () => {
  it("donne le jour et le mois du panier, sans l'année quand elle est la même", () => {
    expect(messagePanierPerime(new Date('2026-09-27T12:36:00Z'), new Date('2026-12-16T19:53:00Z'))).toBe(
      'Cette commande date du 27/09 : les prix ont pu changer. Refaites-la depuis le menu.',
    );
  });

  it("ajoute l'année quand le panier date de l'année précédente", () => {
    expect(messagePanierPerime(new Date('2026-12-30T10:00:00Z'), new Date('2027-01-02T10:00:00Z'))).toBe(
      'Cette commande date du 30/12/2026 : les prix ont pu changer. Refaites-la depuis le menu.',
    );
  });
});
