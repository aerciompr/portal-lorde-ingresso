/**
 * Motor puro de precificação de Par Promocional ("Casadinha" / "Dose Dupla").
 * Usado tanto no frontend (TicketSelector / Admin preview) quanto no backend (/api/orders/create).
 *
 * Importante:
 * - 1 Par = SEMPRE 2 registros `Ticket` (2 QR Codes individuais) e 2 unidades no estoque (`sold += 2`).
 * - Preços sempre em centavos.
 */

export interface PairPricingRule {
  /** Preço unitário avulso em centavos (ex.: 2500 = R$ 25,00) */
  unitPriceCents: number;
  /** Preço do par (2 ingressos) em centavos (ex.: 4000 = R$ 40,00). null/0 = desativado */
  pairPriceCents?: number | null;
  /** true = vende somente em múltiplos de 2 ingressos pelo preço do par */
  pairOnly?: boolean | null;
  /** Limite opcional de pares com preço promocional por pedido (null/0 = ilimitado) */
  maxPairsPerOrder?: number | null;
}

export interface NormalizedPairRule {
  unitPriceCents: number;
  pairPriceCents: number | null;
  pairOnly: boolean;
  maxPairsPerOrder: number | null;
  /** true quando há regra de par ativa (seja avulso+par com desconto, seja somente-par) */
  hasPairRule: boolean;
  /** Economia de 1 par em relação a 2 avulsos (quando aplicável) */
  savingsPerPairCents: number;
}

export interface PairOrderCalc {
  quantity: number;
  pairsCount: number;
  singlesCount: number;
  totalCents: number;
  /** Subtotal cheio sem o desconto promocional de par */
  regularSubtotalCents: number;
  /** Desconto promocional concedido pela regra de par (0 no modo pairOnly, onde o par já é o preço base) */
  pairDiscountCents: number;
  /** Preços unitários cheios (1 entrada por ingresso) para cálculo comparativo de cupom */
  fullUnitPricesCents: number[];
  /** Se adicionar +1 ingresso fecha um novo par promocional, informa o custo extra desse +1 (ex.: R$ 15 em vez de R$ 25) */
  upsellNextTicketCents: number | null;
}

export function normalizePairRule(rule: PairPricingRule): NormalizedPairRule {
  const unitPriceCents = Math.max(0, Math.round(Number(rule.unitPriceCents) || 0));
  const rawPair =
    rule.pairPriceCents != null && Number.isFinite(Number(rule.pairPriceCents))
      ? Math.round(Number(rule.pairPriceCents))
      : 0;
  const pairPriceCents = rawPair > 0 ? rawPair : null;
  const pairOnly = Boolean(rule.pairOnly && pairPriceCents != null);
  const rawMax =
    rule.maxPairsPerOrder != null && Number.isFinite(Number(rule.maxPairsPerOrder))
      ? Math.floor(Number(rule.maxPairsPerOrder))
      : 0;
  const maxPairsPerOrder = rawMax > 0 ? rawMax : null;

  const hasDiscountCombo =
    !pairOnly && pairPriceCents != null && pairPriceCents < unitPriceCents * 2;
  const hasPairRule = pairOnly || hasDiscountCombo;

  const savingsPerPairCents =
    pairPriceCents != null && unitPriceCents * 2 > pairPriceCents
      ? unitPriceCents * 2 - pairPriceCents
      : 0;

  return {
    unitPriceCents,
    pairPriceCents: hasPairRule ? pairPriceCents : null,
    pairOnly,
    maxPairsPerOrder,
    hasPairRule,
    savingsPerPairCents,
  };
}

/**
 * Quantidade máxima de ingressos individuais selecionáveis num único pedido,
 * considerando o estoque restante do lote e as travas `pairOnly` / `maxPairsPerOrder`.
 */
export function getEffectiveSellableQty(
  availableStock: number,
  rule: PairPricingRule
): number {
  const avail = Math.max(0, Math.floor(Number(availableStock) || 0));
  const norm = normalizePairRule(rule);

  if (!norm.pairOnly) {
    return avail;
  }

  // Somente em pares: estoque ímpar arredonda para baixo (1 vaga restante não forma par)
  const evenAvail = Math.floor(avail / 2) * 2;
  if (norm.maxPairsPerOrder != null) {
    return Math.min(evenAvail, norm.maxPairsPerOrder * 2);
  }
  return evenAvail;
}

/**
 * Valida se uma quantidade de ingressos pode ser comprada neste lote/regra.
 */
export function validatePairQuantity(
  quantity: number,
  availableStock: number,
  rule: PairPricingRule
): { ok: true } | { ok: false; error: string } {
  const qty = Math.floor(Number(quantity) || 0);
  const avail = Math.max(0, Math.floor(Number(availableStock) || 0));
  const norm = normalizePairRule(rule);

  if (qty < 1) {
    return { ok: false, error: 'Selecione ao menos 1 ingresso' };
  }

  if (norm.pairOnly) {
    if (avail < 2) {
      return { ok: false, error: 'Lote esgotado para venda em par' };
    }
    if (qty % 2 !== 0) {
      return {
        ok: false,
        error: 'Este ingresso é vendido somente em pares (múltiplos de 2)',
      };
    }
    if (norm.maxPairsPerOrder != null && qty > norm.maxPairsPerOrder * 2) {
      return {
        ok: false,
        error:
          norm.maxPairsPerOrder === 1
            ? 'Limite de 1 par (2 ingressos) por pedido neste evento'
            : `Limite de ${norm.maxPairsPerOrder} pares (${norm.maxPairsPerOrder * 2} ingressos) por pedido`,
      };
    }
  }

  if (qty > avail) {
    return { ok: false, error: avail < 1 ? 'Lote ativo esgotado' : 'Estoque insuficiente' };
  }

  return { ok: true };
}

/**
 * Divide o valor de um par em 2 entradas de centavos cuja soma bate exatamente com `pairPriceCents`.
 */
function splitPairIntoUnits(pairPriceCents: number): [number, number] {
  const first = Math.ceil(pairPriceCents / 2);
  const second = Math.floor(pairPriceCents / 2);
  return [first, second];
}

/**
 * Calcula totais, quantidade de pares aplicados, avulsos e preços cheios de referência.
 */
export function calculatePairOrderPricing(
  quantity: number,
  rule: PairPricingRule
): PairOrderCalc {
  const qty = Math.max(0, Math.floor(Number(quantity) || 0));
  const norm = normalizePairRule(rule);

  if (qty === 0) {
    return {
      quantity: 0,
      pairsCount: 0,
      singlesCount: 0,
      totalCents: 0,
      regularSubtotalCents: 0,
      pairDiscountCents: 0,
      fullUnitPricesCents: [],
      upsellNextTicketCents: null,
    };
  }

  // Sem regra de par ativa → cálculo 100% linear tradicional
  if (!norm.hasPairRule || norm.pairPriceCents == null) {
    const subtotal = qty * norm.unitPriceCents;
    return {
      quantity: qty,
      pairsCount: 0,
      singlesCount: qty,
      totalCents: subtotal,
      regularSubtotalCents: subtotal,
      pairDiscountCents: 0,
      fullUnitPricesCents: Array(qty).fill(norm.unitPriceCents),
      upsellNextTicketCents: null,
    };
  }

  const pairPrice = norm.pairPriceCents;

  // Modo "Somente em Par": o par é o próprio produto base (não há compra avulsa)
  if (norm.pairOnly) {
    const pairsCount = Math.floor(qty / 2);
    const singlesCount = qty % 2;
    const singleFallback = Math.round(pairPrice / 2);
    const totalCents = pairsCount * pairPrice + singlesCount * singleFallback;

    const fullUnitPricesCents: number[] = [];
    const [u1, u2] = splitPairIntoUnits(pairPrice);
    for (let i = 0; i < pairsCount; i++) {
      fullUnitPricesCents.push(u1, u2);
    }
    if (singlesCount > 0) {
      fullUnitPricesCents.push(singleFallback);
    }

    return {
      quantity: qty,
      pairsCount,
      singlesCount,
      totalCents,
      regularSubtotalCents: totalCents,
      pairDiscountCents: 0,
      fullUnitPricesCents,
      upsellNextTicketCents: null,
    };
  }

  // Modo Híbrido: Avulso + Par promocional
  const rawPairs = Math.floor(qty / 2);
  const pairsCount =
    norm.maxPairsPerOrder != null ? Math.min(rawPairs, norm.maxPairsPerOrder) : rawPairs;
  const singlesCount = qty - pairsCount * 2;

  const totalCents = pairsCount * pairPrice + singlesCount * norm.unitPriceCents;
  const regularSubtotalCents = qty * norm.unitPriceCents;
  const pairDiscountCents = Math.max(0, regularSubtotalCents - totalCents);
  const fullUnitPricesCents = Array(qty).fill(norm.unitPriceCents);

  // Se sobrou 1 avulso e ainda pode formar mais um par dentro do limite do pedido
  const canFormAnotherPair =
    singlesCount === 1 &&
    (norm.maxPairsPerOrder == null || pairsCount < norm.maxPairsPerOrder);
  const upsellNextTicketCents = canFormAnotherPair
    ? Math.max(0, pairPrice - norm.unitPriceCents)
    : null;

  return {
    quantity: qty,
    pairsCount,
    singlesCount,
    totalCents,
    regularSubtotalCents,
    pairDiscountCents,
    fullUnitPricesCents,
    upsellNextTicketCents,
  };
}
