#!/bin/sh
# Aplica exclusivamente a migração de Par Promocional (Lote / TicketType), sem `prisma db push`.
set -e
cd /app

if [ -z "$DATABASE_URL" ]; then
  echo "ERRO: DATABASE_URL não está definida."
  exit 1
fi

exec ./node_modules/.bin/prisma db execute \
  --schema=./prisma/schema.prisma \
  --file=./scripts/sql-add-lote-pair.sql
