import { NextRequest, NextResponse } from 'next/server';
import { prisma } from '@/lib/prisma';
import { requireAdminMutation } from '@/lib/request-security';

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

export async function POST(req: NextRequest) {
  const gate = await requireAdminMutation(req);
  if (gate !== true) return gate;

  const body = await req.json();
  const {
    id,
    kind,
    precoCents,
    totalQty,
    viradaAutomatica,
    ativo,
    nome,
    pairPriceCents,
    pairOnly,
    maxPairsPerOrder,
  } = body;

  if (!id || typeof id !== 'string') {
    return NextResponse.json({ error: 'id obrigatório' }, { status: 400 });
  }

  // Suporte também para TicketType (eventos legados / sem lote)
  if (kind === 'ticketType') {
    const existingTt = await prisma.ticketType.findUnique({ where: { id } });
    if (!existingTt) {
      return NextResponse.json({ error: 'Tipo de ingresso não encontrado' }, { status: 404 });
    }

    const nextName =
      nome !== undefined ? String(nome || '').trim() : existingTt.name;
    if (!nextName || nextName.length > 255) {
      return NextResponse.json({ error: 'Nome inválido' }, { status: 400 });
    }

    const nextPrice =
      precoCents !== undefined
        ? parseInt(String(precoCents), 10)
        : existingTt.priceCents;
    if (!Number.isFinite(nextPrice) || nextPrice < 0) {
      return NextResponse.json({ error: 'Preço inválido' }, { status: 400 });
    }

    const nextQty =
      totalQty !== undefined ? parseInt(String(totalQty), 10) : existingTt.totalQty;
    if (!Number.isFinite(nextQty) || nextQty < 1 || nextQty < existingTt.sold) {
      return NextResponse.json(
        { error: `Capacidade inválida (mínimo igual ao já vendido: ${existingTt.sold})` },
        { status: 400 }
      );
    }

    const nextPairPrice =
      pairPriceCents !== undefined
        ? parseOptionalPositiveInt(pairPriceCents)
        : existingTt.pairPriceCents;
    const nextPairOnly =
      pairOnly !== undefined ? Boolean(pairOnly) : Boolean(existingTt.pairOnly);
    const nextMaxPairs =
      maxPairsPerOrder !== undefined
        ? parseOptionalPositiveInt(maxPairsPerOrder)
        : existingTt.maxPairsPerOrder;

    if (nextPairOnly && !nextPairPrice) {
      return NextResponse.json(
        { error: 'Informe o preço do par para ativar "Vender somente em par"' },
        { status: 400 }
      );
    }
    if (!nextPairOnly && nextPairPrice && nextPairPrice >= nextPrice * 2) {
      return NextResponse.json(
        {
          error:
            'No modo avulso + par, o preço do par deve ser menor que 2x o valor individual (ou marque "Vender somente em par")',
        },
        { status: 400 }
      );
    }

    const updated = await prisma.ticketType.update({
      where: { id },
      data: {
        name: nextName,
        priceCents: nextPrice,
        totalQty: nextQty,
        pairPriceCents: nextPairPrice,
        pairOnly: Boolean(nextPairOnly && nextPairPrice),
        maxPairsPerOrder: nextPairPrice ? nextMaxPairs : null,
      },
    });
    return NextResponse.json(updated);
  }

  const existing = await prisma.lote.findUnique({ where: { id } });
  if (!existing) {
    return NextResponse.json({ error: 'Lote não encontrado' }, { status: 404 });
  }

  const data: {
    precoCents?: number;
    totalQty?: number;
    viradaAutomatica?: boolean;
    ativo?: boolean;
    nome?: string;
    pairPriceCents?: number | null;
    pairOnly?: boolean;
    maxPairsPerOrder?: number | null;
  } = {};

  if (nome !== undefined) {
    const n = String(nome || '').trim();
    if (n.length < 1) {
      return NextResponse.json({ error: 'Nome do lote inválido' }, { status: 400 });
    }
    if (n.length > 255) {
      return NextResponse.json({ error: 'Nome do lote muito longo' }, { status: 400 });
    }
    data.nome = n;
  }

  if (precoCents !== undefined) {
    const p = parseInt(String(precoCents), 10);
    if (!Number.isFinite(p) || p < 0) {
      return NextResponse.json({ error: 'Preço inválido (centavos ≥ 0)' }, { status: 400 });
    }
    data.precoCents = p;
  }

  if (totalQty !== undefined) {
    const q = parseInt(String(totalQty), 10);
    if (!Number.isFinite(q) || q < 1) {
      return NextResponse.json({ error: 'Quantidade total inválida (mín. 1)' }, { status: 400 });
    }
    if (q < existing.sold) {
      return NextResponse.json(
        {
          error: `totalQty (${q}) não pode ser menor que já vendido (${existing.sold})`,
        },
        { status: 400 }
      );
    }
    data.totalQty = q;
  }

  if (viradaAutomatica !== undefined) data.viradaAutomatica = !!viradaAutomatica;
  if (ativo !== undefined) data.ativo = !!ativo;

  if (
    pairPriceCents !== undefined ||
    pairOnly !== undefined ||
    maxPairsPerOrder !== undefined
  ) {
    const effectiveUnit = data.precoCents ?? existing.precoCents;
    const nextPairPrice =
      pairPriceCents !== undefined
        ? parseOptionalPositiveInt(pairPriceCents)
        : existing.pairPriceCents;
    const nextPairOnly =
      pairOnly !== undefined ? Boolean(pairOnly) : Boolean(existing.pairOnly);
    const nextMaxPairs =
      maxPairsPerOrder !== undefined
        ? parseOptionalPositiveInt(maxPairsPerOrder)
        : existing.maxPairsPerOrder;

    if (nextPairOnly && !nextPairPrice) {
      return NextResponse.json(
        { error: 'Informe o preço do par para ativar "Vender somente em par"' },
        { status: 400 }
      );
    }
    if (!nextPairOnly && nextPairPrice && nextPairPrice >= effectiveUnit * 2) {
      return NextResponse.json(
        {
          error:
            'No modo avulso + par, o preço do par deve ser menor que 2x o valor individual (ou marque "Vender somente em par")',
        },
        { status: 400 }
      );
    }

    data.pairPriceCents = nextPairPrice;
    data.pairOnly = Boolean(nextPairOnly && nextPairPrice);
    data.maxPairsPerOrder = nextPairPrice ? nextMaxPairs : null;
  }

  if (Object.keys(data).length === 0) {
    return NextResponse.json({ error: 'Nada para atualizar' }, { status: 400 });
  }

  const lote = await prisma.lote.update({ where: { id }, data });

  // Eventos já ativos em produção (ou pós-importação) podem ter lote.ativo=true mas activeLoteId desatualizado
  if (lote.ativo) {
    try {
      const ev = await prisma.event.findUnique({
        where: { id: lote.eventId },
        select: { activeLoteId: true, activeLote: { select: { ativo: true } } },
      });
      if (ev && (!ev.activeLoteId || !ev.activeLote?.ativo || data.ativo === true)) {
        await prisma.event.update({
          where: { id: lote.eventId },
          data: { activeLoteId: lote.id },
        });
      }
    } catch (e) {
      console.error('[lote update] ensure activeLoteId', e);
    }
  }

  // Preço/qtd/ativo: alinha TicketType com lote ativo (evita site “esgotado” com vaga no lote)
  try {
    const { syncTicketTypeCapacityForEvent } = await import('@/lib/lote-ticket-sync');
    await syncTicketTypeCapacityForEvent(lote.eventId);
  } catch (e) {
    console.error('[lote update] sync ticket type', e);
    if (data.precoCents !== undefined) {
      const event = await prisma.event.findUnique({
        where: { id: lote.eventId },
        select: { activeLoteId: true },
      });
      if (event?.activeLoteId === lote.id || data.ativo === true) {
        await prisma.ticketType.updateMany({
          where: { eventId: lote.eventId },
          data: { priceCents: lote.precoCents },
        });
      }
    }
  }

  return NextResponse.json(lote);
}
