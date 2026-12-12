/**
 * Suppression par lots des purges de nuit (12/12) : lot après lot jusqu'à ce
 * qu'il ne reste rien, ou que le temps accordé soit écoulé.
 */
import { ilYaJours, joursLus, supprimerParLots } from './supprimer-par-lots';

/** Une table fictive de `n` lignes. */
function table(n: number) {
  const lignes = Array.from({ length: n }, (_, i) => `ligne-${i}`);
  const lireIds = jest.fn(async (lot: number) => lignes.slice(0, lot));
  const supprimer = jest.fn(async (ids: string[]) => {
    for (const id of ids) lignes.splice(lignes.indexOf(id), 1);
    return ids.length;
  });
  return { lignes, lireIds, supprimer };
}

const sansAttente = async () => undefined;

describe('supprimerParLots', () => {
  it('table vide : rien n’est supprimé, terminé', async () => {
    const t = table(0);
    await expect(supprimerParLots(t.lireIds, t.supprimer, { attendre: sansAttente })).resolves.toEqual({
      supprimees: 0,
      lots: 0,
      termine: true,
    });
    expect(t.supprimer).not.toHaveBeenCalled();
  });

  it('lot après lot jusqu’à la dernière ligne, le dernier lot incomplet arrête la boucle', async () => {
    const t = table(12);
    const bilan = await supprimerParLots(t.lireIds, t.supprimer, { lot: 5, attendre: sansAttente });
    expect(bilan).toEqual({ supprimees: 12, lots: 3, termine: true });
    expect(t.lignes).toEqual([]);
    // 5, 5, 2 : le troisième lot incomplet évite une lecture de plus.
    expect(t.lireIds).toHaveBeenCalledTimes(3);
  });

  it('nombre exact de lots : une dernière lecture vide confirme la fin', async () => {
    const t = table(10);
    expect(await supprimerParLots(t.lireIds, t.supprimer, { lot: 5, attendre: sansAttente })).toEqual({
      supprimees: 10,
      lots: 2,
      termine: true,
    });
    expect(t.lireIds).toHaveBeenCalledTimes(3);
  });

  it('temps accordé écoulé : s’arrête, le reste attend la nuit suivante', async () => {
    const t = table(100);
    let maintenant = 0;
    const horloge = () => maintenant;
    const attendre = async () => {
      maintenant += 1_000;
    };
    // Chaque pause dure une seconde : lots à 0, 1, 2 et 3 s ; après le quatrième, 3 s ≥ 2,5 s, on s'arrête.
    const bilan = await supprimerParLots(t.lireIds, t.supprimer, { lot: 10, dureeMaxMs: 2_500, horloge, attendre });
    expect(bilan).toEqual({ supprimees: 40, lots: 4, termine: false });
    expect(t.lignes).toHaveLength(60);
  });

  it('une pause entre deux lots, jamais après le dernier', async () => {
    const t = table(12);
    const attendre = jest.fn(sansAttente);
    await supprimerParLots(t.lireIds, t.supprimer, { lot: 5, pauseMs: 200, attendre });
    expect(attendre).toHaveBeenCalledTimes(2);
    expect(attendre).toHaveBeenCalledWith(200);
  });
});

describe('joursLus et ilYaJours', () => {
  it('défaut si absent ou illisible, 0 accepté (jamais), décimales tronquées', () => {
    expect(joursLus(undefined, 30)).toBe(30);
    expect(joursLus('  ', 30)).toBe(30);
    expect(joursLus('abc', 30)).toBe(30);
    expect(joursLus('-1', 30)).toBe(30);
    expect(joursLus('0', 30)).toBe(0);
    expect(joursLus('45', 30)).toBe(45);
    expect(joursLus('7.9', 30)).toBe(7);
  });

  it('instant situé N jours avant', () => {
    expect(ilYaJours(new Date('2026-12-12T03:40:00.000Z'), 30)).toEqual(new Date('2026-11-12T03:40:00.000Z'));
  });
});
