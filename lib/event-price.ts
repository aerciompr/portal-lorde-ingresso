import { normalizePairRule } from '@/lib/pair-pricing';

/**
 * Preço "a partir de" exibido nos cards.
 * Prioridade: lote ativo → menor lote com vaga → menor ticketType.
 * (Venda real no checkout usa activeLote.precoCents / pairPriceCents.)
 */

export type EventPriceLoteLike = {
  precoCents: number;
  pairPriceCents?: number | null;
  pairOnly?: boolean | null;
  totalQty?: number;
  sold?: number;
  ativo?: boolean;
};

export type EventPriceTicketTypeLike = {
  priceCents: number;
  pairPriceCents?: number | null;
  pairOnly?: boolean | null;
  totalQty?: number;
  sold?: number;
};

export type EventPriceInput = {
  ticketTypes?: EventPriceTicketTypeLike[];
  lotes?: EventPriceLoteLike[];
  activeLote?: EventPriceLoteLike | null;
};

function effectiveItemPriceCents(item: {
  unitPriceCents: number;
  pairPriceCents?: number | null;
  pairOnly?: boolean | null;
}): number {
  const norm = normalizePairRule(item);
  if (norm.pairOnly && norm.pairPriceCents != null) {
    return norm.pairPriceCents;
  }
  return norm.unitPriceCents;
}

function loteHasSellableStock(lote: EventPriceLoteLike): boolean {
  const remaining = (lote.totalQty ?? 0) - (lote.sold ?? 0);
  const norm = normalizePairRule({
    unitPriceCents: lote.precoCents,
    pairPriceCents: lote.pairPriceCents,
    pairOnly: lote.pairOnly,
  });
  return remaining >= (norm.pairOnly ? 2 : 1);
}

function ticketTypeHasSellableStock(tt: EventPriceTicketTypeLike): boolean {
  const remaining = (tt.totalQty ?? Infinity) - (tt.sold ?? 0);
  const norm = normalizePairRule({
    unitPriceCents: tt.priceCents,
    pairPriceCents: tt.pairPriceCents,
    pairOnly: tt.pairOnly,
  });
  return remaining >= (norm.pairOnly ? 2 : 1);
}

export function eventMinPriceCents(event: EventPriceInput): number {
  if (event.activeLote && Number.isFinite(event.activeLote.precoCents)) {
    return effectiveItemPriceCents({
      unitPriceCents: event.activeLote.precoCents,
      pairPriceCents: event.activeLote.pairPriceCents,
      pairOnly: event.activeLote.pairOnly,
    });
  }

  const lotes = event.lotes || [];
  if (lotes.length > 0) {
    const withStock = lotes.filter(loteHasSellableStock);
    const pool = withStock.length > 0 ? withStock : lotes;
    const prices = pool
      .map((l) =>
        effectiveItemPriceCents({
          unitPriceCents: l.precoCents,
          pairPriceCents: l.pairPriceCents,
          pairOnly: l.pairOnly,
        })
      )
      .filter((p) => Number.isFinite(p));
    if (prices.length) return Math.max(0, Math.min(...prices));
  }

  const tts = event.ticketTypes || [];
  if (tts.length > 0) {
    const prices = tts
      .map((t) =>
        effectiveItemPriceCents({
          unitPriceCents: t.priceCents,
          pairPriceCents: t.pairPriceCents,
          pairOnly: t.pairOnly,
        })
      )
      .filter((p) => Number.isFinite(p));
    if (prices.length) return Math.max(0, Math.min(...prices));
  }

  return 0;
}

/** Dados ricos para o card da Home / Programação (destaca Par quando ativo) */
export function getEventCardPricing(event: EventPriceInput): {
  label: string;
  priceCents: number;
  pairPromoCents: number | null;
  pairOnly: boolean;
} {
  const source =
    event.activeLote ||
    (event.lotes || []).find((l) => l.ativo && loteHasSellableStock(l)) ||
    (event.lotes || [])[0] ||
    null;

  if (source) {
    const norm = normalizePairRule({
      unitPriceCents: source.precoCents,
      pairPriceCents: source.pairPriceCents,
      pairOnly: source.pairOnly,
    });
    if (norm.pairOnly && norm.pairPriceCents != null) {
      return {
        label: 'PAR (2 ENTRADAS)',
        priceCents: norm.pairPriceCents,
        pairPromoCents: null,
        pairOnly: true,
      };
    }
    return {
      label: 'A PARTIR DE',
      priceCents: norm.unitPriceCents,
      pairPromoCents: norm.hasPairRule ? norm.pairPriceCents : null,
      pairOnly: false,
    };
  }

  const firstTt = (event.ticketTypes || [])[0];
  if (firstTt) {
    const norm = normalizePairRule({
      unitPriceCents: firstTt.priceCents,
      pairPriceCents: firstTt.pairPriceCents,
      pairOnly: firstTt.pairOnly,
    });
    if (norm.pairOnly && norm.pairPriceCents != null) {
      return {
        label: 'PAR (2 ENTRADAS)',
        priceCents: norm.pairPriceCents,
        pairPromoCents: null,
        pairOnly: true,
      };
    }
    return {
      label: 'A PARTIR DE',
      priceCents: eventMinPriceCents(event),
      pairPromoCents: norm.hasPairRule ? norm.pairPriceCents : null,
      pairOnly: false,
    };
  }

  return {
    label: 'A PARTIR DE',
    priceCents: 0,
    pairPromoCents: null,
    pairOnly: false,
  };
}

/** Tem vaga comercializável? Respeita mínimo de 2 vagas quando `pairOnly` */
export function eventHasAvailability(event: EventPriceInput): boolean {
  if (event.activeLote) {
    return Boolean(event.activeLote.ativo !== false && loteHasSellableStock(event.activeLote));
  }
  const lotes = event.lotes || [];
  if (lotes.length > 0) {
    return lotes.some((l) => l.ativo !== false && loteHasSellableStock(l));
  }
  const tts = event.ticketTypes || [];
  if (tts.length > 0) {
    return tts.some(ticketTypeHasSellableStock);
  }
  return false;
}
