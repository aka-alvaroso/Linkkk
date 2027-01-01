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

# Una tarea programada puede estar en cualquier carpeta, antes o después del cambio
schedules() {
  [[ $1 == backend/* && $1 != backend/__tests__/* ]] || return 1
  git grep -qF node-cron "$BASE" -- ":(literal)$1" || git grep -qF node-cron "$HEAD" -- ":(literal)$1"
}

# -z: nombres tal cual, también con ñ, espacios o saltos de línea
git diff -z --no-renames --name-status "$BASE" "$HEAD" > "$changes"
while IFS= read -r -d '' status && IFS= read -r -d '' file; do
  case "$file" in
    "$MIGRATIONS" | "$MIGRATIONS"/*)
      # Tampoco se añade nada dentro de la carpeta de una migración que ya existe
      folder=${file#"$MIGRATIONS"/}
      if [[ $status == A ]] && ! git cat-file -e "$BASE:$MIGRATIONS/${folder%%/*}" 2>/dev/null; then sensitive+=("$file")
      else existing+=("$file"); fi ;;
    .github | .github/* | .gitleaks.toml | .gitleaksignore | .gitattributes | */.gitattributes) sensitive+=("$file") ;;
    backend/package.json | frontend/package.json | backend/jest.config.js | backend/v2.js) sensitive+=("$file") ;;
    backend/v2/utils/limits* | backend/v2/jobs | backend/v2/jobs/*) sensitive+=("$file") ;;
    *) if schedules "$file"; then sensitive+=("$file"); fi ;;
  esac
done < "$changes"

# Esto no lo arregla una revisión: alguna base puede tenerlas ya aplicadas
if ((${#existing[@]})); then
  echo 'No se puede cambiar, ampliar ni borrar una migración que ya existe, aunque no se haya publicado.'
  echo 'Para deshacerla, déjala y crea otra que la corrija:'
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

echo 'Cambios delicados (migraciones, límites, tareas programadas, arranque, package.json o la propia puerta):'
printf '%q\n' "${sensitive[@]}"
if [[ ${ACTION:-} == labeled && ${LABEL:-} == delicado-revisado ]]; then
  echo 'Revisado: se acaba de poner la etiqueta delicado-revisado.'
  exit 0
fi
echo 'Falta la revisión. Después de revisarlo, pon la etiqueta delicado-revisado (si ya está, quítala y vuelve a ponerla).'
exit 1
