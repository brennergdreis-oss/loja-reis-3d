#!/usr/bin/env bash
# Roda migração + testes num Postgres local (porta 5433, socket /tmp)
set -e
cd "$(dirname "$0")"
P="psql -h /tmp -p 5433 -U postgres -q"
$P -c "drop database if exists t" -c "create database t"
$P -d t -v ON_ERROR_STOP=1 -f 00_supabase_stub.sql $(printf -- "-f %s " ../migrations/*.sql)
for f in 1*.sql 2*.sql 3*.sql 4*.sql; do $P -d t -t -f $f; done 2>&1 | grep -E "ok -|FALHOU|ERROR|TODOS" | sed "s/^psql:[^ ]* NOTICE:  //"
