import { NextRequest, NextResponse } from 'next/server';
import { activateNewLote } from '@/lib/lote-virada';
import { requireAdminMutation } from '@/lib/request-security';

function parseOptionalPositiveInt(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '') return null;
  const n = parseInt(String(raw), 10);
  if (!Number.isFinite(n) || n <= 0) return null;
  return n;
}

/**
 * Virada manual: cria novo lote, lote anterior fica esgotado + inativo.
 * (virada automática: importar de @/lib/lote-virada — NÃO reexportar daqui)
 */
export async function POST(req: NextRequest) {
  const gate = await requireAdminMutation(req);
  if (gate !== true) return gate;

  const {
    eventId,
    newNome,
    newPreco,
    newQty,
    pairPriceCents,
    pairOnly,
    maxPairsPerOrder,
  } = await req.json();

  if (!eventId || !newNome || newPreco == null || !newQty) {
    return NextResponse.json({ error: 'Dados inválidos' }, { status: 400 });
  }
  const preco = Number(newPreco);
  const qty = Number(newQty);
  if (!Number.isFinite(preco) || preco < 0) {
    return NextResponse.json({ error: 'Preço inválido' }, { status: 400 });
  }
  if (!Number.isFinite(qty) || qty < 1) {
    return NextResponse.json({ error: 'Quantidade inválida (mín. 1)' }, { status: 400 });
  }

  const parsedPair = parseOptionalPositiveInt(pairPriceCents);
  const parsedPairOnly = Boolean(pairOnly);
  const parsedMaxPairs = parseOptionalPositiveInt(maxPairsPerOrder);

  if (parsedPairOnly && !parsedPair) {
    return NextResponse.json(
      { error: 'Informe o preço do par para ativar "Vender somente em par"' },
      { status: 400 }
    );
  }
  if (!parsedPairOnly && parsedPair && parsedPair >= preco * 2) {
    return NextResponse.json(
      {
        error:
          'No modo avulso + par, o preço do par deve ser menor que 2x o valor individual (ou marque "Vender somente em par")',
      },
      { status: 400 }
    );
  }

  try {
    const newLote = await activateNewLote({
      eventId,
      nome: String(newNome).trim(),
      precoCents: preco,
      totalQty: Math.floor(qty),
      pairPriceCents: parsedPair,
      pairOnly: Boolean(parsedPairOnly && parsedPair),
      maxPairsPerOrder: parsedPair ? parsedMaxPairs : null,
      viradaAutomatica: true,
      source: 'manual',
    });

    return NextResponse.json({
      success: true,
      lote: newLote,
      message: 'Lote virado. O lote anterior foi marcado como esgotado.',
    });
  } catch (e: unknown) {
    const msg = e instanceof Error ? e.message : 'Erro na virada';
    return NextResponse.json({ error: msg }, { status: 400 });
  }
}
