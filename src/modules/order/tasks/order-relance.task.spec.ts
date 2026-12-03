/**
 * Tâche d'alerte des paniers à relancer : une alerte par panier, même avec
 * deux backends sur la même base, jamais pour un panier pris ou ignoré, et de
 * nouveau quand une prise expire sans traitement.
 */
import { AWA, commande, monterRelance } from '../relance/relance.base-simulee-spec';
import { RELANCE_SOCKET_EVENT } from '../relance/relance.events';
import { RELANCE_SETTINGS } from '../relance/relance.rules';
import { OrderRelanceTask } from './order-relance.task';

const MAINTENANT = new Date();
const plusTard = (minutes: number) => new Date(MAINTENANT.getTime() + minutes * 60_000);
const plusTot = (minutes: number) => new Date(MAINTENANT.getTime() - minutes * 60_000);

function monterTache(donnees: Parameters<typeof monterRelance>[0]) {
  const monte = monterRelance(donnees);
  const tache = () => new OrderRelanceTask(monte.prisma, monte.service);
  const alertes = () =>
    monte.appGateway.emitToRelances.mock.calls.filter(
      (c: [string, { motif: string }]) => c[0] === RELANCE_SOCKET_EVENT && c[1].motif === 'alerte',
    );
  return { ...monte, tache, alertes };
}

describe('OrderRelanceTask', () => {
  const avant = process.env.DISABLE_RELANCE_CRON;
  afterEach(() => {
    if (avant === undefined) delete process.env.DISABLE_RELANCE_CRON;
    else process.env.DISABLE_RELANCE_CRON = avant;
  });

  it('deux exécutions simultanées (deux backends) : chaque panier n’est alerté qu’une fois', async () => {
    const a = commande(MAINTENANT, 5);
    const b = commande(MAINTENANT, 7);
    const { tache, alertes, journal, relances } = monterTache({ commandes: [a, b] });

    const [premier, second] = await Promise.all([tache().passage(MAINTENANT), tache().passage(MAINTENANT)]);

    expect([...premier, ...second].sort()).toEqual([a.id, b.id].sort());
    const emis = alertes().flatMap((c: [string, { ids: string[]; nouvelles: string[] }]) => c[1].ids);
    expect(emis.sort()).toEqual([a.id, b.id].sort());
    for (const c of alertes()) expect(c[1].nouvelles).toEqual(c[1].ids);
    expect(journal.filter((j) => j.action === 'ALERTE')).toHaveLength(2);
    expect(relances.every((r) => r.alerte_le?.getTime() === MAINTENANT.getTime())).toBe(true);
  });

  it('un second passage n’alerte plus rien, et n’émet rien', async () => {
    const a = commande(MAINTENANT, 5);
    const { tache, alertes, appGateway } = monterTache({ commandes: [a] });

    await tache().passage(MAINTENANT);
    appGateway.emitToRelances.mockClear();
    await expect(tache().passage(new Date(MAINTENANT.getTime() + 30_000))).resolves.toEqual([]);
    expect(alertes()).toHaveLength(0);
  });

  it('panier dont le délai du son n’est pas passé, pris ou ignoré : jamais alerté', async () => {
    const enCours = commande(MAINTENANT, 1);
    const pris = commande(MAINTENANT, 9);
    const ignore = commande(MAINTENANT, 9);
    const { tache, alertes, relances } = monterTache({
      commandes: [enCours, pris, ignore],
      relances: [
        { id: 'r1', order_id: pris.id, alerte_le: null, pris_par_id: AWA.id, pris_le: plusTot(1), prise_expire_le: plusTard(9), ignore_le: null },
        { id: 'r2', order_id: ignore.id, alerte_le: null, pris_par_id: null, prise_expire_le: null, ignore_le: plusTot(1) },
      ],
    });

    await expect(tache().passage(MAINTENANT)).resolves.toEqual([]);
    expect(alertes()).toHaveLength(0);
    expect(relances.every((r) => r.alerte_le === null)).toBe(true);
  });

  /**
   * 03/12 : le panier est à relancer dès sa création (ses actions sont là),
   * le délai ne retarde que le son, et seulement si personne ne s'en occupe.
   */
  it('panier tout juste créé : pas de son ; le délai passé sans que personne le prenne, il sonne une fois', async () => {
    const a = commande(MAINTENANT, 1);
    const { tache, alertes } = monterTache({ commandes: [a] });

    await expect(tache().passage(MAINTENANT)).resolves.toEqual([]);
    expect(alertes()).toHaveLength(0);
    // Défaut : 1 min 30 après la création.
    await expect(tache().passage(plusTard(1))).resolves.toEqual([a.id]);
    await expect(tache().passage(plusTard(1.5))).resolves.toEqual([]);
    expect(alertes()).toHaveLength(1);
  });

  it('pris avant la fin du délai : ne sonne pas, même le délai passé', async () => {
    const a = commande(MAINTENANT, 1);
    const { tache, alertes } = monterTache({
      commandes: [a],
      relances: [{ id: 'r1', order_id: a.id, alerte_le: null, pris_par_id: AWA.id, pris_le: MAINTENANT, prise_expire_le: plusTard(10), ignore_le: null }],
    });

    await expect(tache().passage(plusTard(2))).resolves.toEqual([]);
    expect(alertes()).toHaveLength(0);
  });

  it('pris avant la fin du délai, puis prise expirée sans traitement : il sonne alors', async () => {
    const a = commande(MAINTENANT, 1);
    const { tache, alertes } = monterTache({
      commandes: [a],
      relances: [{ id: 'r1', order_id: a.id, alerte_le: null, pris_par_id: AWA.id, pris_le: MAINTENANT, prise_expire_le: plusTard(10), ignore_le: null }],
    });

    await expect(tache().passage(plusTard(10.5))).resolves.toEqual([a.id]);
    expect(alertes()).toHaveLength(1);
  });

  it('délai réglé à 0 dans Paramètres : le panier sonne dès le premier passage', async () => {
    const a = commande(MAINTENANT, 0);
    const { tache, alertes, settings } = monterTache({ commandes: [a] });
    settings[RELANCE_SETTINGS.DELAI_MINUTES] = '0';

    await expect(tache().passage(MAINTENANT)).resolves.toEqual([a.id]);
    expect(alertes()).toHaveLength(1);
  });

  it('délai réglé à 0 : la création d’un panier le fait sonner sans attendre le prochain passage', async () => {
    delete process.env.DISABLE_RELANCE_CRON;
    const a = commande(MAINTENANT, 0);
    const { tache, alertes, settings, service } = monterTache({ commandes: [a] });
    settings[RELANCE_SETTINGS.DELAI_MINUTES] = '0';
    tache(); // la tâche se branche sur le service à sa création

    await service.surCreation(a.id);

    expect(alertes()).toHaveLength(1);
    expect(alertes()[0][1]).toEqual(expect.objectContaining({ motif: 'alerte', ids: [a.id], nouvelles: [a.id] }));
  });

  it('délai réglé à 5 min : pas de son à 3 min, un son à 5 min', async () => {
    const a = commande(MAINTENANT, 0);
    const { tache, settings } = monterTache({ commandes: [a] });
    settings[RELANCE_SETTINGS.DELAI_MINUTES] = '5';

    await expect(tache().passage(plusTard(3))).resolves.toEqual([]);
    await expect(tache().passage(plusTard(5))).resolves.toEqual([a.id]);
  });

  it('prise expirée sans traitement : la commande sonne de nouveau, une fois', async () => {
    const a = commande(MAINTENANT, 20);
    const { tache, alertes, relances } = monterTache({
      commandes: [a],
      relances: [{ id: 'r1', order_id: a.id, alerte_le: plusTot(17), pris_par_id: AWA.id, pris_le: plusTot(11), prise_expire_le: plusTot(1), ignore_le: null }],
    });

    await expect(tache().passage(MAINTENANT)).resolves.toEqual([a.id]);
    expect(relances[0].alerte_le).toEqual(MAINTENANT);
    await expect(tache().passage(new Date(MAINTENANT.getTime() + 30_000))).resolves.toEqual([]);
    expect(alertes()).toHaveLength(1);
  });

  it('rétablie après une alerte : ne sonne pas de nouveau', async () => {
    const a = commande(MAINTENANT, 20);
    const { tache, alertes } = monterTache({
      commandes: [a],
      relances: [{ id: 'r1', order_id: a.id, alerte_le: plusTot(15), pris_par_id: null, prise_expire_le: null, ignore_le: null }],
    });
    await expect(tache().passage(MAINTENANT)).resolves.toEqual([]);
    expect(alertes()).toHaveLength(0);
  });

  it('DISABLE_RELANCE_CRON=true : ne fait rien', async () => {
    process.env.DISABLE_RELANCE_CRON = 'true';
    const { tache, prisma, alertes } = monterTache({ commandes: [commande(MAINTENANT, 5)] });

    await expect(tache().alerter()).resolves.toEqual([]);
    expect(prisma.order.findMany).not.toHaveBeenCalled();
    expect(alertes()).toHaveLength(0);
  });

  it('une base injoignable ne fait pas tomber la tâche', async () => {
    delete process.env.DISABLE_RELANCE_CRON;
    const { tache, prisma } = monterTache({ commandes: [commande(MAINTENANT, 5)] });
    prisma.order.findMany.mockRejectedValue(new Error('P1001'));

    await expect(tache().alerter()).resolves.toEqual([]);
  });

  it('panier annulé par le client (01/10) : alerté comme un panier en attente, une fois', async () => {
    const a = commande(MAINTENANT, 6, {
      status: 'CANCELLED',
      entity_status: 'DELETED',
      cancelled_by: 'client',
      cancelled_at: plusTot(2),
    });
    const { tache, alertes, journal } = monterTache({ commandes: [a] });

    await expect(tache().passage(MAINTENANT)).resolves.toEqual([a.id]);
    expect(alertes()).toHaveLength(1);
    expect(alertes()[0][1].nouvelles).toEqual([a.id]);
    expect(journal.filter((j) => j.action === 'ALERTE').map((j) => j.order_id)).toEqual([a.id]);
    await expect(tache().passage(new Date(MAINTENANT.getTime() + 30_000))).resolves.toEqual([]);
  });

  it('commande du site à payer à la livraison (19/10) : alertée au premier passage, sans attendre le délai, même ancienne', async () => {
    const neuve = commande(MAINTENANT, 0.1, { payment_method: 'OFFLINE', channel: 'WEB' });
    const ancienne = commande(MAINTENANT, 5 * 60, { payment_method: 'OFFLINE', channel: 'WEB' });
    const panierNeuf = commande(MAINTENANT, 0.1);
    const { tache, alertes, journal } = monterTache({ commandes: [neuve, ancienne, panierNeuf] });

    await expect(tache().passage(MAINTENANT)).resolves.toEqual([neuve.id, ancienne.id].sort());
    expect(alertes()).toHaveLength(1);
    expect(journal.filter((j) => j.action === 'ALERTE').map((j) => j.order_id).sort()).toEqual([neuve.id, ancienne.id].sort());
    // Une fois : le passage suivant ne sonne plus.
    await expect(tache().passage(new Date(MAINTENANT.getTime() + 30_000))).resolves.toEqual([]);
  });
});
