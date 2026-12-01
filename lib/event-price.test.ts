import { describe, expect, it } from 'vitest';
import {
  eventHasAvailability,
  eventMinPriceCents,
  getEventCardPricing,
} from './event-price';

describe('event-price com regra de Par', () => {
  it('exibe Par como preço principal quando activeLote é pairOnly', () => {
    const ev = {
      activeLote: {
        precoCents: 3500,
        pairPriceCents: 4000,
        pairOnly: true,
        totalQty: 50,
        sold: 10,
        ativo: true,
      },
    };
    expect(eventMinPriceCents(ev)).toBe(4000);
    const card = getEventCardPricing(ev);
    expect(card.pairOnly).toBe(true);
    expect(card.priceCents).toBe(4000);
    expect(card.label).toBe('PAR (2 ENTRADAS)');
    expect(eventHasAvailability(ev)).toBe(true);
  });

  it('marca indisponível quando lote pairOnly tem apenas 1 vaga restante', () => {
    const ev = {
      activeLote: {
        precoCents: 3500,
        pairPriceCents: 4000,
        pairOnly: true,
        totalQty: 50,
        sold: 49,
        ativo: true,
      },
    };
    expect(eventHasAvailability(ev)).toBe(false);
  });

  it('exibe preço individual + badge de par no modo híbrido (avulso + par)', () => {
    const ev = {
      activeLote: {
        precoCents: 2500,
        pairPriceCents: 4000,
        pairOnly: false,
        totalQty: 50,
        sold: 49,
        ativo: true,
      },
    };
    expect(eventMinPriceCents(ev)).toBe(2500);
    const card = getEventCardPricing(ev);
    expect(card.pairOnly).toBe(false);
    expect(card.priceCents).toBe(2500);
    expect(card.pairPromoCents).toBe(4000);
    // Com 1 vaga restante ainda vende 1 individual!
    expect(eventHasAvailability(ev)).toBe(true);
  });
});
