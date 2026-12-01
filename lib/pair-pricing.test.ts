import { describe, expect, it } from 'vitest';
import {
  calculatePairOrderPricing,
  getEffectiveSellableQty,
  normalizePairRule,
  validatePairQuantity,
} from './pair-pricing';

describe('pair-pricing', () => {
  it('calcula avulso + par promocional ilimitado (ex.: 1=25, 2=40, 3=65, 4=80)', () => {
    const rule = { unitPriceCents: 2500, pairPriceCents: 4000, pairOnly: false };

    const q1 = calculatePairOrderPricing(1, rule);
    expect(q1.totalCents).toBe(2500);
    expect(q1.pairsCount).toBe(0);
    expect(q1.singlesCount).toBe(1);
    expect(q1.pairDiscountCents).toBe(0);
    expect(q1.upsellNextTicketCents).toBe(1500); // +R$ 15 fecha o par de R$ 40

    const q2 = calculatePairOrderPricing(2, rule);
    expect(q2.totalCents).toBe(4000);
    expect(q2.pairsCount).toBe(1);
    expect(q2.singlesCount).toBe(0);
    expect(q2.regularSubtotalCents).toBe(5000);
    expect(q2.pairDiscountCents).toBe(1000);
    expect(q2.upsellNextTicketCents).toBeNull();

    const q3 = calculatePairOrderPricing(3, rule);
    expect(q3.totalCents).toBe(6500); // 40 + 25
    expect(q3.pairsCount).toBe(1);
    expect(q3.singlesCount).toBe(1);
    expect(q3.regularSubtotalCents).toBe(7500);
    expect(q3.pairDiscountCents).toBe(1000);
    expect(q3.upsellNextTicketCents).toBe(1500); // +R$ 15 fecha o 2º par

    const q4 = calculatePairOrderPricing(4, rule);
    expect(q4.totalCents).toBe(8000); // 2 pares = 80
    expect(q4.pairsCount).toBe(2);
    expect(q4.singlesCount).toBe(0);
    expect(q4.pairDiscountCents).toBe(2000);
  });

  it('respeita maxPairsPerOrder no modo híbrido (ex.: máx 1 par -> 4 ingressos = 40 + 25 + 25 = 90)', () => {
    const rule = {
      unitPriceCents: 2500,
      pairPriceCents: 4000,
      pairOnly: false,
      maxPairsPerOrder: 1,
    };

    const q3 = calculatePairOrderPricing(3, rule);
    expect(q3.totalCents).toBe(6500);
    expect(q3.upsellNextTicketCents).toBeNull(); // já usou o 1 par permitido

    const q4 = calculatePairOrderPricing(4, rule);
    expect(q4.totalCents).toBe(9000);
    expect(q4.pairsCount).toBe(1);
    expect(q4.singlesCount).toBe(2);
    expect(q4.pairDiscountCents).toBe(1000);
  });

  it('funciona no modo somente-par (pairOnly) e trava estoque ímpar / limite de pares', () => {
    const ruleSinglePair = {
      unitPriceCents: 2500,
      pairPriceCents: 4000,
      pairOnly: true,
      maxPairsPerOrder: 1,
    };

    // Estoque 50, mas maxPairsPerOrder=1 -> só vende até 2 ingressos por pedido
    expect(getEffectiveSellableQty(50, ruleSinglePair)).toBe(2);
    // Estoque 1 -> não forma par (0 disponíveis)
    expect(getEffectiveSellableQty(1, ruleSinglePair)).toBe(0);

    expect(validatePairQuantity(1, 50, ruleSinglePair).ok).toBe(false);
    expect(validatePairQuantity(2, 50, ruleSinglePair).ok).toBe(true);
    expect(validatePairQuantity(4, 50, ruleSinglePair).ok).toBe(false);
    expect(validatePairQuantity(2, 1, ruleSinglePair).ok).toBe(false);

    const calc = calculatePairOrderPricing(2, ruleSinglePair);
    expect(calc.totalCents).toBe(4000);
    expect(calc.pairsCount).toBe(1);
    expect(calc.pairDiscountCents).toBe(0); // par é o preço base
    expect(calc.fullUnitPricesCents).toEqual([2000, 2000]);
  });

  it('ignora promoção de par no modo avulso se pairPrice >= 2x unitPrice (nunca cobra mais caro)', () => {
    const norm = normalizePairRule({
      unitPriceCents: 2000,
      pairPriceCents: 4500,
      pairOnly: false,
    });
    expect(norm.hasPairRule).toBe(false);
    const calc = calculatePairOrderPricing(2, {
      unitPriceCents: 2000,
      pairPriceCents: 4500,
      pairOnly: false,
    });
    expect(calc.totalCents).toBe(4000);
  });
});
