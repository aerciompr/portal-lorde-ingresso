'use client';

import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { formatPrice } from '@/lib/utils';
import { toast } from 'sonner';
import { Users, Sparkles, Check } from 'lucide-react';
import { matchTicketTypeToLote } from '@/lib/lote-match';
import { getMarketingAttribution } from '@/lib/marketing-attribution';
import { trackBeginCheckout, trackViewItem } from '@/lib/client-tracking';
import {
  calculatePairOrderPricing,
  getEffectiveSellableQty,
  normalizePairRule,
} from '@/lib/pair-pricing';

interface TicketType {
  id: string;
  name: string;
  description?: string | null;
  priceCents: number;
  pairPriceCents?: number | null;
  pairOnly?: boolean | null;
  maxPairsPerOrder?: number | null;
  totalQty: number;
  sold: number;
}

interface Lote {
  id: string;
  nome: string;
  precoCents: number;
  pairPriceCents?: number | null;
  pairOnly?: boolean | null;
  maxPairsPerOrder?: number | null;
  totalQty: number;
  sold: number;
  ordem: number;
  ativo: boolean;
  viradaAutomatica?: boolean;
}

interface Props {
  event: {
    id: string;
    slug: string;
    title: string;
    ticketTypes: TicketType[];
    lotes?: Lote[];
    activeLote?: Lote | null;
  };
}

export default function TicketSelector({ event }: Props) {
  const [quantities, setQuantities] = useState<Record<string, number>>({});
  const [promoCode, setPromoCode] = useState('');
  const [loading, setLoading] = useState(false);
  const router = useRouter();

  useEffect(() => {
    const activePrice = event.activeLote?.pairOnly && event.activeLote?.pairPriceCents
      ? event.activeLote.pairPriceCents
      : event.activeLote?.precoCents;
    const lowest =
      activePrice ??
      Math.min(...event.ticketTypes.map((t) => t.priceCents).filter((v) => v > 0));
    trackViewItem({
      eventId: event.id,
      title: event.title,
      valueCents: Number.isFinite(lowest) ? lowest : 0,
    });
  }, [event.id, event.title, event.ticketTypes, event.activeLote]);

  const currentLote = useMemo(() => {
    if (event.activeLote && event.activeLote.ativo) return event.activeLote;
    return event.lotes?.find((l) => l.ativo) || event.activeLote || null;
  }, [event.activeLote, event.lotes]);
  const hasLotes = (event.lotes?.length || 0) > 0;

  const lotesOrdenados = useMemo(() => {
    return [...(event.lotes || [])].sort((a, b) => (a.ordem ?? 0) - (b.ordem ?? 0));
  }, [event.lotes]);

  /** Lotes já encerrados (histórico) — não inclui o ativo */
  const lotesHistorico = useMemo(() => {
    return lotesOrdenados.filter((l) => {
      if (currentLote && l.id === currentLote.id) return false;
      const minNeeded = l.pairOnly && (l.pairPriceCents ?? 0) > 0 ? 2 : 1;
      return !l.ativo || l.totalQty - l.sold < minNeeded;
    });
  }, [lotesOrdenados, currentLote]);

  // Tipo de ingresso do lote ativo (não usa ticketTypes[0] cegamente — isso bloqueava Lote 1)
  const matchedType = useMemo(() => {
    if (!currentLote) return event.ticketTypes[0] || null;
    return matchTicketTypeToLote(currentLote, event.ticketTypes);
  }, [currentLote, event.ticketTypes]);

  const loteDisponivel = currentLote
    ? Math.max(0, currentLote.totalQty - currentLote.sold)
    : 0;

  const typeDisponivel = (tt: TicketType) => Math.max(0, tt.totalQty - tt.sold);

  const activeRule = useMemo(() => {
    if (currentLote) {
      return normalizePairRule({
        unitPriceCents: currentLote.precoCents,
        pairPriceCents: currentLote.pairPriceCents,
        pairOnly: currentLote.pairOnly,
        maxPairsPerOrder: currentLote.maxPairsPerOrder,
      });
    }
    if (matchedType) {
      return normalizePairRule({
        unitPriceCents: matchedType.priceCents,
        pairPriceCents: matchedType.pairPriceCents,
        pairOnly: matchedType.pairOnly,
        maxPairsPerOrder: matchedType.maxPairsPerOrder,
      });
    }
    return normalizePairRule({ unitPriceCents: 0 });
  }, [currentLote, matchedType]);

  // Com lotes: o LOTE é a fonte da verdade, respeitando `pairOnly` e `maxPairsPerOrder`
  const rawAvail =
    currentLote && currentLote.ativo
      ? loteDisponivel
      : matchedType
        ? typeDisponivel(matchedType)
        : 0;

  const sellableQty = getEffectiveSellableQty(rawAvail, activeRule);
  const qtyId = matchedType?.id || event.ticketTypes[0]?.id || '';
  const selectedQty = qtyId ? quantities[qtyId] || 0 : 0;

  // Quando o lote vende exclusivamente 1 par por pedido (ex.: "só um par por R$ 40"), já pré-seleciona 1 par (2 ingressos)
  useEffect(() => {
    if (
      hasLotes &&
      qtyId &&
      activeRule.pairOnly &&
      activeRule.maxPairsPerOrder === 1 &&
      sellableQty >= 2
    ) {
      setQuantities((prev) => (prev[qtyId] === undefined ? { ...prev, [qtyId]: 2 } : prev));
    }
  }, [hasLotes, qtyId, activeRule.pairOnly, activeRule.maxPairsPerOrder, sellableQty]);

  const lotePricing = useMemo(
    () => calculatePairOrderPricing(selectedQty, activeRule),
    [selectedQty, activeRule]
  );

  // Fallback sem lotes (múltiplos TicketTypes)
  const fallbackPricing = useMemo(() => {
    let totalCents = 0;
    let regularSubtotalCents = 0;
    let pairDiscountCents = 0;
    for (const tt of event.ticketTypes) {
      const q = quantities[tt.id] || 0;
      if (q <= 0) continue;
      const calc = calculatePairOrderPricing(q, {
        unitPriceCents: tt.priceCents,
        pairPriceCents: tt.pairPriceCents,
        pairOnly: tt.pairOnly,
        maxPairsPerOrder: tt.maxPairsPerOrder,
      });
      totalCents += calc.totalCents;
      regularSubtotalCents += calc.regularSubtotalCents;
      pairDiscountCents += calc.pairDiscountCents;
    }
    return { totalCents, regularSubtotalCents, pairDiscountCents };
  }, [event.ticketTypes, quantities]);

  const total = hasLotes ? lotePricing.totalCents : fallbackPricing.totalCents;
  const activePairDiscount = hasLotes
    ? lotePricing.pairDiscountCents
    : fallbackPricing.pairDiscountCents;

  const updateQty = (id: string, delta: number, stepOverride?: number) => {
    const step = stepOverride ?? (activeRule.pairOnly ? 2 : 1);
    setQuantities((prev) => {
      const current = prev[id] || 0;
      const next = Math.max(0, Math.min(current + delta * step, sellableQty));
      return { ...prev, [id]: next };
    });
  };

  const setExactQty = (id: string, targetQty: number) => {
    setQuantities((prev) => ({
      ...prev,
      [id]: Math.max(0, Math.min(targetQty, sellableQty)),
    }));
  };

  const hasSelection = Object.values(quantities).some((q) => q > 0);

  async function handleBuy() {
    if (!hasSelection) return;
    setLoading(true);

    const items = Object.entries(quantities)
      .filter(([, q]) => q > 0)
      .map(([ticketTypeId, quantity]) => ({ ticketTypeId, quantity }));

    try {
      const res = await fetch('/api/orders/create', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          eventId: event.id,
          items,
          ...(promoCode.trim() ? { promoCode: promoCode.trim() } : {}),
          attribution: getMarketingAttribution(),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Erro ao criar pedido');

      trackBeginCheckout({
        orderId: data.orderId,
        eventId: event.id,
        title: event.title,
        valueCents: data.totalCents || total,
        quantity: items.reduce((sum, item) => sum + item.quantity, 0),
      });

      if (data.pairKeptOverPromo) {
        toast.info(
          `Promoção de Par mantida: o desconto já é maior que o cupom ${data.ignoredPromoCode || ''} (não cumulativo).`
        );
      } else if (data.promoApplied) {
        toast.success(
          `Cupom ${data.promoApplied} aplicado` +
            (data.discountCents ? ` (−${formatPrice(data.discountCents)})` : '')
        );
      }

      router.push(`/checkout/${data.orderId}`);
    } catch (e: unknown) {
      toast.error((e as Error).message || 'Falha ao iniciar compra');
    } finally {
      setLoading(false);
    }
  }

  // ——— UI: com lotes (recomendado) ———
  if (hasLotes) {
    const soldOutActive =
      !currentLote || !currentLote.ativo || sellableQty < (activeRule.pairOnly ? 2 : 1);

    const activeName = currentLote?.nome || 'Ingresso';
    const canOfferPairCard =
      !activeRule.pairOnly &&
      activeRule.hasPairRule &&
      activeRule.pairPriceCents != null &&
      sellableQty >= 2;

    const pairsSelected = lotePricing.pairsCount;

    return (
      <div>
        {lotesHistorico.length > 0 && (
          <div className="mb-5 space-y-1.5">
            <div className="text-[10px] uppercase tracking-widest text-zinc-500 mb-2">
              Lotes anteriores
            </div>
            {lotesHistorico.map((l) => (
              <div
                key={l.id}
                className="flex items-center justify-between py-2 px-3 rounded-xl bg-zinc-950/50 border border-white/5 text-sm"
              >
                <span className="text-zinc-500 line-through decoration-zinc-600">{l.nome}</span>
                <span className="text-[11px] text-red-400/90 font-medium">Esgotado</span>
              </div>
            ))}
          </div>
        )}

        {currentLote && !soldOutActive && qtyId ? (
          <div className="mb-2">
            {/* Cabeçalho do Lote Ativo */}
            <div className="flex justify-between items-start gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-xl font-semibold tracking-tight text-white">
                    {activeName}
                  </span>
                  {activeRule.pairOnly && (
                    <span className="text-[10px] uppercase tracking-wider font-semibold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Somente em Par
                    </span>
                  )}
                </div>
                {activeRule.pairOnly && activeRule.pairPriceCents != null ? (
                  <div className="text-xs text-zinc-400 mt-1">
                    2 ingressos individuais ({formatPrice(Math.round(activeRule.pairPriceCents / 2))}{' '}
                    por pessoa)
                  </div>
                ) : (
                  <div className="text-xs text-zinc-500 mt-0.5">Valor individual</div>
                )}
              </div>

              <div className="text-right shrink-0">
                <div className="text-xl font-semibold tabular-nums text-white">
                  {formatPrice(
                    activeRule.pairOnly && activeRule.pairPriceCents != null
                      ? activeRule.pairPriceCents
                      : activeRule.unitPriceCents
                  )}
                </div>
                {activeRule.pairOnly && (
                  <div className="text-[11px] text-emerald-400 font-medium">o par</div>
                )}
              </div>
            </div>

            {/* Card clicável de destaque para Par Promocional (modo híbrido: Avulso + Par) */}
            {canOfferPairCard && activeRule.pairPriceCents != null && (
              <button
                type="button"
                onClick={() => setExactQty(qtyId, selectedQty >= 2 ? selectedQty : 2)}
                className={`mt-4 w-full text-left rounded-2xl p-3.5 border transition-all ${
                  pairsSelected > 0
                    ? 'bg-emerald-500/15 border-emerald-400/60 shadow-sm shadow-emerald-950/40'
                    : 'bg-zinc-950/70 border-emerald-500/30 hover:border-emerald-400/60 hover:bg-emerald-500/10'
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 min-w-0">
                    <span className="w-7 h-7 rounded-lg bg-emerald-500/20 text-emerald-300 flex items-center justify-center shrink-0">
                      {pairsSelected > 0 ? <Check className="w-4 h-4" /> : <Users className="w-4 h-4" />}
                    </span>
                    <div className="min-w-0">
                      <div className="text-sm font-semibold text-white flex items-center gap-1.5 flex-wrap">
                        <span>Levar Par (2 ingressos)</span>
                        {activeRule.savingsPerPairCents > 0 && (
                          <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-500/20 text-emerald-300">
                            −{formatPrice(activeRule.savingsPerPairCents)}
                          </span>
                        )}
                      </div>
                      <div className="text-[11px] text-zinc-400">
                        {formatPrice(Math.round(activeRule.pairPriceCents / 2))} cada · 2 QR Codes
                        individuais
                        {activeRule.maxPairsPerOrder === 1 ? ' · máx. 1 par/pedido' : ''}
                      </div>
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="text-xs text-zinc-500 line-through tabular-nums">
                      {formatPrice(activeRule.unitPriceCents * 2)}
                    </div>
                    <div className="text-base font-bold text-emerald-400 tabular-nums">
                      {formatPrice(activeRule.pairPriceCents)}
                    </div>
                  </div>
                </div>
              </button>
            )}

            {/* Controle de quantidade */}
            <div className="mt-4">
              {activeRule.pairOnly ? (
                <div className="flex items-center justify-between gap-3 rounded-xl bg-zinc-950/60 border border-white/10 px-3.5 py-2.5">
                  <div className="text-xs text-zinc-300">
                    {selectedQty === 0 ? (
                      <span className="text-zinc-400">Selecione a quantidade de pares</span>
                    ) : (
                      <>
                        <span className="font-semibold text-white">
                          {selectedQty / 2} {selectedQty / 2 === 1 ? 'par' : 'pares'}
                        </span>{' '}
                        <span className="text-zinc-400">({selectedQty} ingressos)</span>
                      </>
                    )}
                    {activeRule.maxPairsPerOrder === 1 && (
                      <div className="text-[10px] text-zinc-500 mt-0.5">
                        Limite de 1 par por pedido
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => updateQty(qtyId, -1, 2)}
                      className="w-9 h-9 flex items-center justify-center border border-white/20 rounded-lg active:bg-white/5 disabled:opacity-40"
                      disabled={selectedQty === 0}
                    >
                      −
                    </button>
                    <div className="min-w-[2.25rem] text-center font-mono text-lg tabular-nums">
                      {selectedQty / 2}
                    </div>
                    <button
                      type="button"
                      onClick={() => updateQty(qtyId, +1, 2)}
                      className="w-9 h-9 flex items-center justify-center border border-white/20 rounded-lg active:bg-white/5 disabled:opacity-40"
                      disabled={selectedQty >= sellableQty || sellableQty < 2}
                    >
                      +
                    </button>
                  </div>
                </div>
              ) : (
                <div className="flex items-center justify-between gap-3">
                  <span className="text-xs text-zinc-400">Quantidade de ingressos</span>
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => updateQty(qtyId, -1, 1)}
                      className="w-9 h-9 flex items-center justify-center border border-white/20 rounded-lg active:bg-white/5 disabled:opacity-40"
                      disabled={selectedQty === 0}
                    >
                      −
                    </button>
                    <div className="w-10 text-center font-mono text-lg tabular-nums">
                      {selectedQty}
                    </div>
                    <button
                      type="button"
                      onClick={() => updateQty(qtyId, +1, 1)}
                      className="w-9 h-9 flex items-center justify-center border border-white/20 rounded-lg active:bg-white/5 disabled:opacity-40"
                      disabled={selectedQty >= sellableQty || sellableQty < 1}
                    >
                      +
                    </button>
                  </div>
                </div>
              )}

              {/* Upsell inteligente: quando está com qtd ímpar (ex.: 1 ingresso = R$ 25) e +1 fecha um Par! */}
              {!activeRule.pairOnly &&
                lotePricing.upsellNextTicketCents != null &&
                activeRule.pairPriceCents != null &&
                selectedQty + 1 <= sellableQty && (
                  <button
                    type="button"
                    onClick={() => updateQty(qtyId, +1, 1)}
                    className="mt-3 w-full flex items-center justify-between gap-2 text-left text-xs px-3 py-2 rounded-xl bg-amber-500/10 border border-amber-500/25 text-amber-200 hover:bg-amber-500/15 transition"
                  >
                    <span className="flex items-center gap-1.5">
                      <Sparkles className="w-3.5 h-3.5 text-amber-400 shrink-0" />
                      <span>
                        Adicione <strong>+1 ingresso</strong> por só{' '}
                        <strong>{formatPrice(lotePricing.upsellNextTicketCents)}</strong> e feche
                        o Par!
                      </span>
                    </span>
                    <span className="font-semibold text-amber-300 shrink-0">+1 →</span>
                  </button>
                )}
            </div>
          </div>
        ) : (
          <div className="p-4 text-center text-red-400 bg-red-950/20 rounded-xl text-sm mb-4">
            {currentLote ? `${currentLote.nome} esgotado` : 'Sem lote ativo no momento'}
          </div>
        )}

        {/* Resumo detalhado do combo (quando tem Par aplicado no pedido) */}
        {selectedQty > 0 && (lotePricing.pairsCount > 0 || activeRule.pairOnly) && (
          <div className="mt-4 pt-3 border-t border-white/10 text-xs space-y-1 text-zinc-400">
            <div className="flex justify-between">
              <span>
                {lotePricing.pairsCount}{' '}
                {lotePricing.pairsCount === 1 ? 'Par promocional' : 'Pares promocionais'}
                {lotePricing.singlesCount > 0
                  ? ` + ${lotePricing.singlesCount} individual`
                  : ` (${selectedQty} ingressos)`}
              </span>
              {lotePricing.pairDiscountCents > 0 && (
                <span className="line-through text-zinc-500 tabular-nums">
                  {formatPrice(lotePricing.regularSubtotalCents)}
                </span>
              )}
            </div>
            {lotePricing.pairDiscountCents > 0 && (
              <div className="flex justify-between text-emerald-400 font-medium">
                <span>Desconto Combo Par</span>
                <span className="tabular-nums">−{formatPrice(lotePricing.pairDiscountCents)}</span>
              </div>
            )}
          </div>
        )}

        <div className="flex items-baseline justify-between py-4 border-t border-white/10 mt-3">
          <div className="text-sm text-zinc-400">TOTAL</div>
          <div className="text-3xl font-semibold tabular-nums tracking-tighter">
            {formatPrice(total)}
          </div>
        </div>

        <div className="mb-3">
          <label className="text-[11px] text-zinc-500 block mb-1">Cupom (opcional)</label>
          <input
            className="input w-full uppercase"
            placeholder="Código promocional"
            value={promoCode}
            onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
          />
          {activePairDiscount > 0 && (
            <div className="text-[10px] text-zinc-500 mt-1">
              Promoção de Par não cumulativa com cupom (prevalece o maior desconto).
            </div>
          )}
        </div>

        <button
          type="button"
          onClick={handleBuy}
          disabled={!hasSelection || loading || soldOutActive}
          className="btn btn-primary w-full text-base disabled:opacity-50"
        >
          {loading ? 'Processando...' : 'Continuar para o pagamento →'}
        </button>
        <div className="text-[10px] text-center text-zinc-500 mt-2">
          Você será redirecionado para o checkout seguro
        </div>
      </div>
    );
  }

  // ——— Fallback sem lotes: ticket types ———
  return (
    <div>
      {event.ticketTypes.map((tt) => {
        const rule = normalizePairRule({
          unitPriceCents: tt.priceCents,
          pairPriceCents: tt.pairPriceCents,
          pairOnly: tt.pairOnly,
          maxPairsPerOrder: tt.maxPairsPerOrder,
        });
        const available = getEffectiveSellableQty(typeDisponivel(tt), rule);
        const qty = quantities[tt.id] || 0;
        const step = rule.pairOnly ? 2 : 1;
        const minNeeded = rule.pairOnly ? 2 : 1;

        return (
          <div key={tt.id} className="mb-5 border-b border-white/10 pb-5 last:border-b-0 last:pb-0">
            <div className="flex justify-between gap-2">
              <div>
                <div className="font-medium flex items-center gap-2 flex-wrap">
                  <span>{tt.name}</span>
                  {rule.pairOnly && (
                    <span className="text-[10px] px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      Somente em Par
                    </span>
                  )}
                </div>
                {!rule.pairOnly && rule.hasPairRule && rule.pairPriceCents != null && (
                  <div className="text-xs text-emerald-400 mt-0.5">
                    Leve o Par (2 ingressos) por {formatPrice(rule.pairPriceCents)}
                  </div>
                )}
                {available < minNeeded && (
                  <div className="text-xs mt-1 text-red-400">Esgotado</div>
                )}
              </div>
              <div className="text-right shrink-0">
                <div className="font-semibold tabular-nums">
                  {formatPrice(
                    rule.pairOnly && rule.pairPriceCents != null
                      ? rule.pairPriceCents
                      : tt.priceCents
                  )}
                </div>
                {rule.pairOnly && <div className="text-[10px] text-emerald-400">o par</div>}
              </div>
            </div>

            <div className="flex items-center gap-3 mt-3">
              <button
                type="button"
                onClick={() =>
                  setQuantities((prev) => ({
                    ...prev,
                    [tt.id]: Math.max(0, (prev[tt.id] || 0) - step),
                  }))
                }
                className="w-9 h-9 flex items-center justify-center border border-white/20 rounded-lg active:bg-white/5 disabled:opacity-40"
                disabled={qty === 0 || available < minNeeded}
              >
                −
              </button>
              <div className="min-w-[2.5rem] text-center font-mono text-lg tabular-nums">
                {rule.pairOnly ? `${qty / 2} par` : qty}
              </div>
              <button
                type="button"
                onClick={() =>
                  setQuantities((prev) => ({
                    ...prev,
                    [tt.id]: Math.min(available, (prev[tt.id] || 0) + step),
                  }))
                }
                className="w-9 h-9 flex items-center justify-center border border-white/20 rounded-lg active:bg-white/5 disabled:opacity-40"
                disabled={qty >= available || available < minNeeded}
              >
                +
              </button>
            </div>
          </div>
        );
      })}

      <div className="flex items-baseline justify-between py-4">
        <div className="text-sm text-zinc-400">TOTAL</div>
        <div className="text-3xl font-semibold tabular-nums tracking-tighter">
          {formatPrice(total)}
        </div>
      </div>

      <div className="mb-3">
        <label className="text-[11px] text-zinc-500 block mb-1">Cupom (opcional)</label>
        <input
          className="input w-full uppercase"
          placeholder="Código promocional"
          value={promoCode}
          onChange={(e) => setPromoCode(e.target.value.toUpperCase())}
        />
        {activePairDiscount > 0 && (
          <div className="text-[10px] text-zinc-500 mt-1">
            Promoção de Par não cumulativa com cupom (prevalece o maior desconto).
          </div>
        )}
      </div>

      <button
        type="button"
        onClick={handleBuy}
        disabled={!hasSelection || loading}
        className="btn btn-primary w-full text-base disabled:opacity-50"
      >
        {loading ? 'Processando...' : 'Continuar para o pagamento →'}
      </button>
      <div className="text-[10px] text-center text-zinc-500 mt-2">
        Você será redirecionado para o checkout seguro
      </div>
    </div>
  );
}
