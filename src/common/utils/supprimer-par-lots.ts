/**
 * SUPPRESSION PAR LOTS, pour les purges de nuit (12/12).
 *
 * Une seule grosse suppression sur une table de plusieurs centaines de
 * milliers de lignes tient la base occupée de longues minutes et gonfle le
 * journal de transactions. Ici, on lit un lot d'identifiants, on le supprime,
 * on souffle un instant, et on recommence, jusqu'à ce qu'il n'y ait plus rien
 * ou que le temps accordé pour la nuit soit écoulé : le reste partira la nuit
 * suivante. La première nuit après la mise en ligne rattrape ainsi l'arriéré
 * sans ralentir le reste.
 */

export interface OptionsSuppressionParLots {
  /** Lignes par lot. */
  lot?: number;
  /** Temps accordé à la purge, en millisecondes : au-delà, on s'arrête. */
  dureeMaxMs?: number;
  /** Pause entre deux lots, en millisecondes. */
  pauseMs?: number;
  /** Horloge, remplacée dans les tests. */
  horloge?: () => number;
  /** Attente, remplacée dans les tests. */
  attendre?: (ms: number) => Promise<void>;
}

export interface BilanSuppression {
  supprimees: number;
  lots: number;
  /** Faux : le temps accordé est écoulé, il reste des lignes pour la nuit suivante. */
  termine: boolean;
}

export const LOT_PAR_DEFAUT = 5_000;
export const DUREE_MAX_PAR_DEFAUT_MS = 10 * 60 * 1000;
export const PAUSE_PAR_DEFAUT_MS = 200;

const attenteReelle = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * `lireIds(n)` rend au plus `n` identifiants de lignes à supprimer ;
 * `supprimer(ids)` les supprime et rend le nombre de lignes supprimées.
 */
export async function supprimerParLots(
  lireIds: (n: number) => Promise<string[]>,
  supprimer: (ids: string[]) => Promise<number>,
  options: OptionsSuppressionParLots = {},
): Promise<BilanSuppression> {
  const lot = options.lot ?? LOT_PAR_DEFAUT;
  const dureeMax = options.dureeMaxMs ?? DUREE_MAX_PAR_DEFAUT_MS;
  const pause = options.pauseMs ?? PAUSE_PAR_DEFAUT_MS;
  const horloge = options.horloge ?? Date.now;
  const attendre = options.attendre ?? attenteReelle;

  const debut = horloge();
  let supprimees = 0;
  let lots = 0;

  for (;;) {
    const ids = await lireIds(lot);
    if (ids.length === 0) return { supprimees, lots, termine: true };
    supprimees += await supprimer(ids);
    lots += 1;
    // Lot incomplet : il n'y avait plus rien derrière.
    if (ids.length < lot) return { supprimees, lots, termine: true };
    if (horloge() - debut >= dureeMax) return { supprimees, lots, termine: false };
    await attendre(pause);
  }
}

/**
 * Jours de conservation lus dans une variable d'environnement : défaut si
 * absente ou illisible, 0 = jamais de purge.
 */
export function joursLus(brut: string | undefined, defaut: number): number {
  if (brut === undefined || brut.trim() === '') return defaut;
  const n = Number(brut.trim());
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : defaut;
}

/** Instant situé `jours` jours avant `maintenant`. */
export const ilYaJours = (maintenant: Date, jours: number): Date =>
  new Date(maintenant.getTime() - jours * 24 * 60 * 60 * 1000);
