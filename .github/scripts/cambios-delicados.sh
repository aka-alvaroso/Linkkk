#!/usr/bin/env bash
# Uso: cambios-delicados.sh <base> <cambio>, con REVIEWED=true si ya está revisado
set -euo pipefail

BASE=$(git merge-base "$1" "$2")
HEAD=$2
MIGRATIONS=backend/v2/prisma/migrations
changed() { git diff --no-renames --name-only --diff-filter="$1" "$BASE" "$HEAD" -- "${@:2}"; }

# Esto no lo arregla una revisión: la base real ya las tiene aplicadas
old=$(changed MD "$MIGRATIONS")
if [[ -n $old ]]; then
  printf 'No se puede cambiar ni borrar una migración que ya existe. Hay que crear otra:\n%s\n' "$old"
  exit 1
fi
if git grep -n 'pull_request_target' "$HEAD" -- .github/workflows; then
  echo 'pull_request_target no se permite: daría permisos al código de cualquiera.'
  exit 1
fi

reasons=()

# Borrar, cambiar o renombrar lo que hay, modificar datos, exigir algo que las
# filas antiguas no tienen, o un valor nuevo que la versión publicada no entiende
RISKY='\bDROP\b|\bTRUNCATE\b|\bDELETE[[:space:]]+FROM\b|\bUPDATE[[:space:]]+("|ONLY\b|[a-z_]+[[:space:]]+SET\b)|\bINSERT[[:space:]]+INTO\b|\bRENAME\b|\bALTER[[:space:]]+COLUMN\b|\bSET[[:space:]]+NOT[[:space:]]+NULL\b|\bADD[[:space:]]+VALUE\b|\bCREATE[[:space:]]+UNIQUE\b|\bEXECUTE\b'
REQUIRED='\bADD[[:space:]]+COLUMN\b.*\bNOT[[:space:]]+NULL\b'
while IFS= read -r file; do
  [[ $file == *.sql ]] || continue
  sql=$(git show "$HEAD:$file" | sed 's/--.*//')
  lines=$(grep -inE "$RISKY" <<<"$sql" || true)
  lines+=$(grep -inE "$REQUIRED" <<<"$sql" | grep -viE '\bDEFAULT\b' || true)
  [[ -z $lines ]] || reasons+=("$file"$'\n'"$lines")
done < <(changed A "$MIGRATIONS")

while IFS= read -r file; do
  [[ -z $file ]] || reasons+=("$file: límites, tareas programadas o la propia puerta")
done < <(changed AMD backend/v2/utils/limits.js backend/v2/jobs .github)

if [[ ${#reasons[@]} -eq 0 ]]; then
  echo 'No hay cambios delicados.'
  exit 0
fi

printf '%s\n\n' 'Cambios delicados:' "${reasons[@]}"
if [[ ${REVIEWED:-false} == true ]]; then
  echo 'Revisado: lleva la etiqueta delicado-revisado.'
  exit 0
fi
echo 'Falta la revisión. Después de revisarlo, pon la etiqueta delicado-revisado (si ya está, quítala y vuelve a ponerla).'
exit 1
