import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { generateUniqueCode } from '@/lib/utils';
import { withDbRetry } from '@/lib/db-retry';
import {
  calculatePairOrderPricing,
  validatePairQuantity,
  type PairPricingRule,
} from '@/lib/pair-pricing';

export async function POST(req: NextRequest) {
  let reservedPromoId: string | null = null;
  try {
    const { eventId, items, promoCode, attribution } = await req.json(); // items: [{ticketTypeId, quantity}]

    if (!eventId || !Array.isArray(items) || items.length === 0) {
      return NextResponse.json({ error: 'Dados inválidos' }, { status: 400 });
    }

    const event = await prisma.event.findUnique({
      where: { id: eventId },
      include: {
        ticketTypes: true,
        activeLote: true,
        lotes: { where: { ativo: true }, orderBy: { ordem: 'asc' } },
      },
    });
    if (!event) return NextResponse.json({ error: 'Evento não encontrado' }, { status: 404 });

    // Fallback defensivo para eventos já em produção cujo lote está ativo=true mas activeLoteId ficou null
    const resolvedActiveLote =
      event.activeLote && event.activeLote.ativo
        ? event.activeLote
        : event.lotes[0] || null;

    let subtotalCents = 0;
    let pairTotalCents = 0;
    let pairDiscountCents = 0;
    let pairsAppliedCount = 0;
    const orderItems: { ticketTypeId: string; quantity: number; priceCents: number }[] = [];
    const fullUnitPricesCents: number[] = [];

    const currentPrice = resolvedActiveLote?.precoCents;
    const hasActiveLote = Boolean(resolvedActiveLote?.id && resolvedActiveLote.ativo);
    // Com lote ativo: estoque do LOTE manda (não sync de TicketType no hot path — evita 1205)
    const loteAvail = hasActiveLote
      ? Math.max(0, resolvedActiveLote!.totalQty - resolvedActiveLote!.sold)
      : null;

    let qtyTotal = 0;
    for (const item of items) {
      const qty = Math.floor(Number(item.quantity) || 0);
      const tt = event.ticketTypes.find((t: { id: string }) => t.id === item.ticketTypeId);
      if (!tt) throw new Error('Tipo de ingresso inválido');

      // Com lote: só o restante do lote limita a venda
      const typeAvail = Math.max(0, tt.totalQty - tt.sold);
      const avail =
        loteAvail != null ? Math.max(0, loteAvail - qtyTotal) : typeAvail;

      if (qty > avail || qty < 1) {
        return NextResponse.json(
          {
            error:
              loteAvail != null && loteAvail < 1
                ? 'Lote ativo esgotado'
                : `Estoque insuficiente para ${tt.name}`,
          },
          { status: 400 }
        );
      }

      if (!hasActiveLote) {
        const ttRule: PairPricingRule = {
          unitPriceCents: tt.priceCents,
          pairPriceCents: tt.pairPriceCents,
          pairOnly: tt.pairOnly,
          maxPairsPerOrder: tt.maxPairsPerOrder,
        };
        const check = validatePairQuantity(qty, typeAvail, ttRule);
        if (!check.ok) {
          return NextResponse.json({ error: check.error }, { status: 400 });
        }
        const ttCalc = calculatePairOrderPricing(qty, ttRule);
        subtotalCents += ttCalc.regularSubtotalCents;
        pairTotalCents += ttCalc.totalCents;
        pairDiscountCents += ttCalc.pairDiscountCents;
        pairsAppliedCount += ttCalc.pairsCount;
        fullUnitPricesCents.push(...ttCalc.fullUnitPricesCents);
      }

      // Self-heal totalQty só SEM lote (com lote o sold++ do tipo não bloqueia venda)
      if (!hasActiveLote && tt.sold + qty > tt.totalQty) {
        const newTotal = tt.sold + qty;
        await withDbRetry(
          () =>
            prisma.ticketType.update({
              where: { id: tt.id },
              data: { totalQty: newTotal },
            }),
          { label: 'ticketType.totalQty self-heal' }
        );
        tt.totalQty = newTotal;
      }

      qtyTotal += qty;
      const price = currentPrice ?? tt.priceCents;
      orderItems.push({ ticketTypeId: tt.id, quantity: qty, priceCents: price });
    }

    if (hasActiveLote && resolvedActiveLote) {
      const loteRule: PairPricingRule = {
        unitPriceCents: resolvedActiveLote.precoCents,
        pairPriceCents: resolvedActiveLote.pairPriceCents,
        pairOnly: resolvedActiveLote.pairOnly,
        maxPairsPerOrder: resolvedActiveLote.maxPairsPerOrder,
      };
      const check = validatePairQuantity(qtyTotal, loteAvail ?? 0, loteRule);
      if (!check.ok) {
        return NextResponse.json({ error: check.error }, { status: 400 });
      }
      const loteCalc = calculatePairOrderPricing(qtyTotal, loteRule);
      subtotalCents = loteCalc.regularSubtotalCents;
      pairTotalCents = loteCalc.totalCents;
      pairDiscountCents = loteCalc.pairDiscountCents;
      pairsAppliedCount = loteCalc.pairsCount;
      fullUnitPricesCents.push(...loteCalc.fullUnitPricesCents);
    }

    const activeLoteId = resolvedActiveLote?.id;
    const rawPromo = typeof promoCode === 'string' ? promoCode.trim() : '';

    const { applyAndReservePromo, createPromoRedemption, validatePromoCode } =
      await import('@/lib/promo');

    let totalCents = pairTotalCents;
    let finalDiscountCents = pairDiscountCents;
    let promoApplied: string | null = null;
    let promoCodeId: string | null = null;
    let promoTicketQty = qtyTotal;
    let pairKeptOverPromo = false;
    let ignoredPromoCode: string | null = null;

    if (rawPromo) {
      if (pairDiscountCents > 0) {
        // Regra de negócio: Par e Cupom NÃO acumulam — prevalece o maior desconto sobre o valor cheio.
        const preview = await validatePromoCode({
          code: rawPromo,
          eventId,
          unitPricesCents: fullUnitPricesCents,
        });
        if (!preview.ok) {
          return NextResponse.json(
            { error: preview.error || 'Cupom inválido' },
            { status: 400 }
          );
        }

        if (preview.totalCents < pairTotalCents) {
          // Cupom oferece desconto maior que o Par → aplica cupom sobre o valor cheio
          const promo = await applyAndReservePromo({
            code: rawPromo,
            eventId,
            unitPricesCents: fullUnitPricesCents,
          });
          if (!promo.applied) {
            const errMsg =
              'error' in promo && promo.error ? promo.error : 'Cupom inválido';
            return NextResponse.json({ error: errMsg }, { status: 400 });
          }
          if (promo.promoCodeId) reservedPromoId = promo.promoCodeId;
          totalCents = promo.totalCents;
          finalDiscountCents = promo.discountCents;
          promoApplied = promo.applied;
          promoCodeId = promo.promoCodeId;
          promoTicketQty = promo.ticketQty;
        } else {
          // O preço do Par já é melhor ou igual → mantém o Par e não consome o cupom
          pairKeptOverPromo = true;
          ignoredPromoCode = preview.code;
        }
      } else {
        const promo = await applyAndReservePromo({
          code: rawPromo,
          eventId,
          unitPricesCents: fullUnitPricesCents,
        });
        // Cupom informado mas inválido → bloqueia (evita comprar achando que tinha desconto)
        if (!promo.applied) {
          const errMsg =
            'error' in promo && promo.error ? promo.error : 'Cupom inválido';
          return NextResponse.json({ error: errMsg }, { status: 400 });
        }
        if (promo.promoCodeId) reservedPromoId = promo.promoCodeId;
        totalCents = promo.totalCents;
        finalDiscountCents = promo.discountCents;
        promoApplied = promo.applied;
        promoCodeId = promo.promoCodeId;
        promoTicketQty = promo.ticketQty;
      }
    }

    const usedPairComboDiscount = !promoApplied && pairDiscountCents > 0;
    const feeHint = promoApplied
      ? `cupom ${promoApplied} (-${finalDiscountCents} centavos)`
      : usedPairComboDiscount
        ? `combo par (-${finalDiscountCents} centavos)`
        : undefined;

    const cleanAttribution = (key: string, max = 255) => {
      if (!attribution || typeof attribution !== 'object') return undefined;
      const value = (attribution as Record<string, unknown>)[key];
      return typeof value === 'string' ? value.trim().slice(0, max) || undefined : undefined;
    };
    const orderData: Record<string, unknown> = {
      eventId,
      buyerName: 'Checkout em andamento',
      buyerEmail: '',
      totalCents,
      status: 'pending',
      feeDetails: feeHint,
      loteId: activeLoteId,
      discountCents: finalDiscountCents || 0,
      utmSource: cleanAttribution('utmSource'),
      utmMedium: cleanAttribution('utmMedium'),
      utmCampaign: cleanAttribution('utmCampaign'),
      utmContent: cleanAttribution('utmContent'),
      utmTerm: cleanAttribution('utmTerm'),
      gclid: cleanAttribution('gclid'),
      fbclid: cleanAttribution('fbclid'),
      landingPage: cleanAttribution('landingPage', 500),
      referrer: cleanAttribution('referrer', 500),
      tickets: {
        create: orderItems.flatMap((item) =>
          Array.from({ length: item.quantity }).map(() => ({
            ticketTypeId: item.ticketTypeId,
            uniqueCode: generateUniqueCode(),
            qrPayload: '',
            status: 'valid',
          }))
        ),
      },
    };

    if (promoCodeId) {
      orderData.promoCodeId = promoCodeId;
      orderData.promoCodeLabel = promoApplied;
    } else if (promoApplied) {
      // legado sem tabela / sem id
      orderData.promoCodeLabel = promoApplied;
    } else if (usedPairComboDiscount) {
      orderData.promoCodeLabel = 'COMBO PAR';
    }

    let order;
    try {
      order = await prisma.order.create({
        data: orderData as Parameters<typeof prisma.order.create>[0]['data'],
        include: { tickets: true },
      });
    } catch (e) {
      // Colunas promo podem não existir ainda — tenta sem elas
      const msg = e instanceof Error ? e.message : '';
      if (
        msg.includes('promoCode') ||
        msg.includes('discountCents') ||
        msg.includes('Unknown argument') ||
        msg.includes('P2022')
      ) {
        order = await prisma.order.create({
          data: {
            eventId,
            buyerName: 'Checkout em andamento',
            buyerEmail: '',
            totalCents,
            status: 'pending',
            feeDetails: feeHint,
            loteId: activeLoteId,
            tickets: {
              create: orderItems.flatMap((item) =>
                Array.from({ length: item.quantity }).map(() => ({
                  ticketTypeId: item.ticketTypeId,
                  uniqueCode: generateUniqueCode(),
                  qrPayload: '',
                  status: 'valid',
                }))
              ),
            },
          },
          include: { tickets: true },
        });
      } else {
        throw e;
      }
    }

    if (promoCodeId) {
      await createPromoRedemption({
        promoCodeId,
        orderId: order.id,
        discountCents: finalDiscountCents,
        ticketQty: promoTicketQty,
      });
    }
    reservedPromoId = null; // amarrado ao order

    const qtyReserved = orderItems.reduce((s, i) => s + i.quantity, 0);

    // Estoque: lote primeiro (fonte da verdade); TicketType com retry (pode contender)
    if (activeLoteId) {
      await withDbRetry(
        () =>
          prisma.lote.update({
            where: { id: activeLoteId },
            data: { sold: { increment: qtyReserved } },
          }),
        { label: 'lote.sold++' }
      );
    }

    for (const item of orderItems) {
      await withDbRetry(
        () =>
          prisma.ticketType.update({
            where: { id: item.ticketTypeId },
            data: { sold: { increment: item.quantity } },
          }),
        { label: `ticketType.sold++ ${item.ticketTypeId}` }
      );
    }

    // Low-stock e virada: fora do caminho crítico (pay + cron já viram; e-mail não segura lock)
    if (activeLoteId) {
      const loteIdForAlert = activeLoteId;
      setImmediate(() => {
        void import('@/lib/lote-stock-alerts')
          .then(({ checkLoteLowStockAlert }) => checkLoteLowStockAlert(loteIdForAlert))
          .catch((e) => console.error('[CREATE ORDER] lote low-stock (async)', e));
      });
    }
    // Virada automática: finalize-paid + cron — não no create (evita cascade de UPDATE)

    const { logOrderEvent } = await import('@/lib/order-log');
    await logOrderEvent(
      order.id,
      'created',
      'Checkout iniciado',
      `${qtyReserved} ingresso(s) · ${totalCents} centavos · evento ${event.title}`,
      {
        eventId,
        loteId: activeLoteId,
        items: orderItems.map((i) => ({
          ticketTypeId: i.ticketTypeId,
          quantity: i.quantity,
          priceCents: i.priceCents,
        })),
        pairsAppliedCount: promoApplied ? 0 : pairsAppliedCount,
        promo: promoApplied || (usedPairComboDiscount ? 'COMBO PAR' : null),
        discountCents: finalDiscountCents || 0,
        subtotalCents,
      }
    );

    return NextResponse.json({
      orderId: order.id,
      totalCents,
      subtotalCents,
      promoApplied,
      discountCents: finalDiscountCents,
      pairApplied: !promoApplied && pairsAppliedCount > 0,
      pairKeptOverPromo,
      ignoredPromoCode,
    });
  } catch (e: unknown) {
    if (reservedPromoId) {
      try {
        await prisma.promoCode.update({
          where: { id: reservedPromoId },
          data: { reservedUses: { decrement: 1 } },
        });
      } catch {
        /* ignore */
      }
    }
    console.error(e);
    const msg = e instanceof Error ? e.message : 'Erro interno';
    return NextResponse.json({ error: msg }, { status: 500 });
  }
}
