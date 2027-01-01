#!/usr/bin/env bash
# Uso: cambios-delicados.sh <base> <cambio>
# ACTION y LABEL son el evento de GitHub y la etiqueta que se acaba de poner.
# Siempre se ejecuta la versión de la rama de destino, no la del propio cambio.
set -euo pipefail

BASE=$(git merge-base "$1" "$2")
HEAD=$2
MIGRATIONS=backend/v2/prisma/migrations
existing=() sensitive=()
changes=$(mktemp)
trap 'rm -f "$changes"' EXIT

# -z: nombres tal cual, también con ñ, espacios o saltos de línea
git diff -z --no-renames --name-status "$BASE" "$HEAD" > "$changes"
while IFS= read -r -d '' status && IFS= read -r -d '' file; do
  case "$file" in
    "$MIGRATIONS" | "$MIGRATIONS"/*)
      if [[ $status == A ]]; then sensitive+=("$file"); else existing+=("$file"); fi ;;
    .github | .github/* | .gitleaks.toml | .gitleaksignore | .gitattributes | */.gitattributes) sensitive+=("$file") ;;
    backend/v2/utils/limits.js | backend/v2/jobs | backend/v2/jobs/*) sensitive+=("$file") ;;
  esac
done < "$changes"

# Esto no lo arregla una revisión: la base real ya las tiene aplicadas
if ((${#existing[@]})); then
  echo 'No se puede cambiar ni borrar una migración que ya existe. Hay que crear otra:'
  printf '%q\n' "${existing[@]}"
  exit 1
fi
if git grep -n 'pull_request_target' "$HEAD" -- .github/workflows; then
  echo 'pull_request_target no se permite: daría permisos al código de cualquiera.'
  exit 1
fi
if ((${#sensitive[@]} == 0)); then
  echo 'No hay cambios delicados.'
  exit 0
fi

echo 'Cambios delicados (migraciones, límites, tareas programadas o la propia puerta):'
printf '%q\n' "${sensitive[@]}"
if [[ ${ACTION:-} == labeled && ${LABEL:-} == delicado-revisado ]]; then
  echo 'Revisado: se acaba de poner la etiqueta delicado-revisado.'
  exit 0
fi
echo 'Falta la revisión. Después de revisarlo, pon la etiqueta delicado-revisado (si ya está, quítala y vuelve a ponerla).'
exit 1
