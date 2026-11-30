/**
 * Aperçu des frais de livraison : pour quel client et sous quel canal les
 * offres sont cherchées.
 *
 * Signalement du 30/11 : l'aperçu répondait toujours pour l'application. Le
 * formulaire du back-office recevait la gratuité d'une offre « App
 * uniquement » et l'enregistrait comme des frais saisis à la main. Si l'un de
 * ces tests casse, relisez client-apercu-frais.rules.ts avant de l'adapter.
 */

import { OrderChannel } from '@prisma/client';
import { canalDeLApercu, clientDeLApercu } from './client-apercu-frais.rules';

const AGENT = { id: 'agent-1', role: 'CALL_CENTER' };
const CLIENT = { id: 'client-1' };

describe('canalDeLApercu', () => {
  it("invité ou client connecté : les offres de l'application", () => {
    expect(canalDeLApercu(undefined)).toBe('APP');
    expect(canalDeLApercu(null)).toBe('APP');
    expect(canalDeLApercu(CLIENT)).toBe('APP');
  });

  it("personnel, nouvelle commande : les offres du centre d'appels", () => {
    expect(canalDeLApercu(AGENT)).toBe('CALL_CENTER');
    expect(canalDeLApercu(AGENT, null)).toBe('CALL_CENTER');
  });

  it("personnel qui modifie une commande : le canal où elle est née", () => {
    expect(canalDeLApercu(AGENT, { channel: OrderChannel.APP, auto: true })).toBe('APP');
    expect(canalDeLApercu(AGENT, { channel: OrderChannel.WEB, auto: false })).toBe('APP');
    expect(canalDeLApercu(AGENT, { channel: OrderChannel.CALL_CENTER, auto: false })).toBe('CALL_CENTER');
    expect(canalDeLApercu(AGENT, { channel: OrderChannel.RESTAURANT, auto: false })).toBe('CALL_CENTER');
  });

  it("un client ne choisit pas son canal en nommant une commande", () => {
    expect(canalDeLApercu(CLIENT, { channel: OrderChannel.CALL_CENTER, auto: false })).toBe('APP');
    expect(canalDeLApercu(undefined, { channel: OrderChannel.CALL_CENTER, auto: false })).toBe('APP');
  });
});

describe('clientDeLApercu', () => {
  it('client connecté : lui-même, quel que soit le paramètre', () => {
    expect(clientDeLApercu(CLIENT, 'autre-client')).toBe('client-1');
  });

  it('personnel : le client de la commande en cours de saisie', () => {
    expect(clientDeLApercu(AGENT, 'client-2')).toBe('client-2');
    expect(clientDeLApercu(AGENT)).toBeNull();
  });

  it('invité : personne, le paramètre est ignoré', () => {
    expect(clientDeLApercu(undefined, 'client-2')).toBeNull();
  });
});
