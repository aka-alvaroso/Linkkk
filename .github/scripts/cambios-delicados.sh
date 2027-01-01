#!/usr/bin/env bash
# Uso: cambios-delicados.sh <base> <cambio>   o   cambios-delicados.sh --lista
# ACTION y LABEL son el evento de GitHub y la etiqueta que se acaba de poner.
# Siempre se ejecuta la versión de la rama de destino, no la del propio cambio.
set -euo pipefail

# Con / al final, la carpeta entera. Si un archivo cambia de nombre hay que cambiarlo
# aquí en el mismo PR: la prueba falla mientras falte alguno
LIST=(
  # Dependencias, arranque y configuración
  Caddyfile
  backend/{package.json,pnpm-lock.yaml,pnpm-workspace.yaml,.npmrc,ecosystem.config.js,jest.config.js,v2.js}
  frontend/{package.json,pnpm-lock.yaml,pnpm-workspace.yaml,.npmrc,ecosystem.config.js}
  backend/v2/config/environment.js
  # Base de datos y tareas programadas
  backend/v2/prisma/schema.prisma
  backend/v2/{jobs,scripts}/
  # Cuentas
  backend/v2/controllers/{auth,user}.js
  backend/v2/validators/{auth,user}.js
  backend/v2/services/{googleOAuth,githubOAuth}.js
  backend/v2/utils/{password,jwtSecrets}.js
  # Accesos y límites
  backend/v2/{middlewares,routers}/
  backend/v2/utils/{clientIp,limits}.js
  # Pagos
  backend/v2/controllers/subscription.js
  backend/v2/services/stripe.js
  # Enlaces: a dónde llevan, sus reglas y su límite de visitas
  backend/v2/controllers/{link,linkRules}.js
  backend/v2/utils/{linkRulesEngine,visitLimit}.js
  # Imágenes, correo y destinos
  backend/v2/services/{cloudinary,emailService,safeBrowsing}.js
  backend/v2/utils/webhookValidator.js
  backend/v2/controllers/domain.js
)
# Llegan con cambios que aún no están unidos: piden la etiqueta, pero pueden no existir
SOON=(
  backend/v2/utils/{accountOwner,requester,quota,passwordAttempts,imageQuota}.js
)
if [[ $1 == --lista ]]; then printf '%s\n' "${LIST[@]}"; exit; fi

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

listed() {
  local entry
  for entry in "${LIST[@]}" "${SOON[@]}"; do
    if [[ $1 == "${entry%/}" || ( $entry == */ && $1 == "$entry"* ) ]]; then return 0; fi
  done
  return 1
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
    backend/v2/utils/limits*) sensitive+=("$file") ;;
    *) if listed "$file" || schedules "$file"; then sensitive+=("$file"); fi ;;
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

echo 'Cambios delicados (cuentas, accesos, pagos, enlaces, correo, base de datos, dependencias, configuración o la propia puerta):'
printf '%q\n' "${sensitive[@]}"
if [[ ${ACTION:-} == labeled && ${LABEL:-} == delicado-revisado ]]; then
  echo 'Revisado: se acaba de poner la etiqueta delicado-revisado.'
  exit 0
fi
echo "Falta la revisión. La etiqueta delicado-revisado solo se pone después de una revisión que nombre este commit exacto: $(git rev-parse "$HEAD")"
echo 'Si la etiqueta ya está puesta, quítala y vuelve a ponerla después de esa revisión.'
exit 1
