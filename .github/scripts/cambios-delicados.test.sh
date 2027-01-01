#!/usr/bin/env bash
# Prueba cambios-delicados.sh en un repositorio temporal
set -euo pipefail
here=$(cd "$(dirname "$0")" && pwd)
repo=$(mktemp -d); trap 'rm -rf "$repo"' EXIT
cd "$repo"
git init -q; git config user.name prueba; git config user.email prueba@example.com; git config core.autocrlf false; git config core.symlinks false
M=backend/v2/prisma/migrations
mkdir -p $M/1_vieja backend/v2/jobs backend/v2/controllers src; echo viejo > backend/v2/controllers/auth.js
echo 'SELECT 1;' > $M/1_vieja/migration.sql; echo a > src/a.js; echo a > backend/v2/jobs/a.js
echo 'require("node-cron")' > backend/v2/otra.js
git add .; git commit -qm base; base=$(git rev-parse HEAD)
failed=0

# caso <nombre> <ok|label|never> ; el cambio llega por stdin
caso() {
  git checkout -q --force "$base"; git clean -qfd
  bash -eu; git add -A; git commit -qm cambio --allow-empty
  local sin=0 con=0 want
  ACTION=synchronize LABEL='' bash "$here/cambios-delicados.sh" "$base" HEAD >/dev/null || sin=1
  ACTION=labeled LABEL=delicado-revisado bash "$here/cambios-delicados.sh" "$base" HEAD >/dev/null || con=1
  case $2 in ok) want=00 ;; label) want=10 ;; never) want=11 ;; esac
  if [[ $sin$con == "$want" ]]; then echo "bien  $1"; else echo "MAL   $1 ($sin$con)"; failed=1; fi
}
migracion() { caso "$1" label <<<"mkdir -p '$M/$2'; cat > '$M/$2/migration.sql' <<'SQL'
$3
SQL"; }

caso 'cambio normal' ok <<<'echo b > src/a.js'
migracion 'migración que parece inofensiva' 2_a 'CREATE TABLE x (id int);'
migracion 'ALTER sin COLUMN' 2_b 'ALTER TABLE x ALTER y TYPE int;'
migracion 'orden partida en líneas' 2_c $'DROP\nTABLE x;'
migracion 'UPDATE con alias' 2_d 'UPDATE x AS z SET y = 1;'
migracion 'MERGE' 2_e 'MERGE INTO x USING y ON true WHEN MATCHED THEN DELETE;'
migracion 'carpeta con ñ' 2_añadir 'DROP TABLE x;'
migracion 'carpeta con espacios y comillas' '2 "x" y' 'DROP TABLE x;'
caso 'migración que es un enlace' label <<<"mkdir $M/2_f; h=\$(printf ../../x | git hash-object -w --stdin); git update-index --add --cacheinfo 120000,\$h,$M/2_f/migration.sql; git checkout -q -- $M/2_f"
caso 'migración existente cambiada' never <<<"echo x >> $M/1_vieja/migration.sql"
caso 'migración existente borrada' never <<<"rm -r $M/1_vieja"
caso 'archivo nuevo en una migración existente' never <<<"echo x > $M/1_vieja/otro.sql"
caso 'migración existente movida' never <<<"git mv $M/1_vieja $M/0_vieja"
caso 'tarea programada' label <<<'echo b > backend/v2/jobs/a.js'
for f in backend/v2/utils/limits.js backend/v2/utils/limitsPro.js backend/v2/utils/limits/pro.js backend/v2.js backend/package.json frontend/package.json backend/jest.config.js; do
  caso "$f" label <<<"mkdir -p \$(dirname $f); echo a > $f"
done
caso 'tarea programada en otra carpeta' label <<<"mkdir -p 'backend/v2/ñ'; echo 'require(\"node-cron\")' > 'backend/v2/ñ/x.js'"
caso 'tarea programada que se borra' label <<<'rm backend/v2/otra.js'
caso 'node-cron solo en una prueba' ok <<<'mkdir -p backend/__tests__; echo "node-cron" > backend/__tests__/x.js'
while IFS= read -r f; do caso "pide: $f" label <<<"mkdir -p \"\$(dirname '$f')\"; echo a > '$f'"; done <<'LISTA'
Caddyfile
backend/pnpm-lock.yaml
frontend/ecosystem.config.js
backend/v2/config/environment.js
backend/v2/prisma/schema.prisma
backend/v2/controllers/auth.js
backend/v2/controllers/user.js
backend/v2/controllers/domain.js
backend/v2/controllers/subscription.js
backend/v2/controllers/link.js
backend/v2/controllers/linkRules.js
backend/v2/utils/linkRulesEngine.js
backend/v2/utils/visitLimit.js
backend/v2/middlewares/nuevo.js
backend/v2/middlewares/ñ/nuevo archivo.js
backend/v2/routers/link.js
backend/v2/services/cloudinary.js
backend/v2/services/safeBrowsing.js
backend/v2/services/stripe.js
backend/v2/utils/clientIp.js
backend/v2/utils/accountOwner.js
backend/v2/utils/requester.js
backend/v2/utils/quota.js
backend/v2/utils/passwordAttempts.js
backend/v2/utils/imageQuota.js
backend/v2/utils/webhookValidator.js
LISTA
while IFS= read -r f; do caso "no pide: $f" ok <<<"mkdir -p \"\$(dirname '$f')\"; echo a > '$f'"; done <<'LISTA'
README.md
backend/Caddyfile
backend/__tests__/auth.test.js
backend/v2/controllers/tag.js
backend/v2/services/telegramService.js
backend/v2/controllers/auth.js.md
backend/v2/routersViejos.js
frontend/app/page.tsx
LISTA
caso 'archivo de la lista que se borra' label <<<'rm backend/v2/controllers/auth.js'
caso 'archivo de la lista que sale con otro nombre' label <<<'git mv backend/v2/controllers/auth.js src/auth.js'
caso 'carpeta de la lista que pasa a ser un enlace' label <<<'h=$(printf ../../x | git hash-object -w --stdin); git update-index --add --cacheinfo "120000,$h,backend/v2/routers"; git checkout -q -- backend/v2/routers'
caso 'flujo nuevo' label <<<'mkdir -p .github/workflows; echo a > .github/workflows/x.yml'
caso 'pull_request_target' never <<<'mkdir -p .github/workflows; echo "on: pull_request_target" > .github/workflows/x.yml'
for f in .gitleaks.toml .gitleaksignore .gitattributes src/.gitattributes; do caso "$f" label <<<"echo a > $f"; done

# Cambiar un archivo existente por un enlace es el estado T
git checkout -q --force "$base"; git clean -qfd
hash=$(printf ../../x | git hash-object -w --stdin)
git update-index --cacheinfo "120000,$hash,$M/1_vieja/migration.sql"; git update-index --cacheinfo "120000,$hash,backend/v2/jobs/a.js"
git commit -qm enlace
if ACTION=labeled LABEL=delicado-revisado bash "$here/cambios-delicados.sh" "$base" HEAD >/dev/null; then echo 'MAL   migración existente cambiada por un enlace'; failed=1; else echo 'bien  migración existente cambiada por un enlace'; fi

# La etiqueta solo vale en el momento de ponerla
git checkout -q --force "$base"; echo b > backend/v2/jobs/a.js; git commit -qam tarea
evento() {
  local got=pasa
  ACTION=$1 LABEL=$2 bash "$here/cambios-delicados.sh" "$base" HEAD >/dev/null || got=para
  if [[ $got == "$3" ]]; then echo "bien  $1 '$2': $3"; else echo "MAL   $1 '$2': $got"; failed=1; fi
}
evento labeled delicado-revisado pasa
evento labeled documentation para
evento unlabeled delicado-revisado para
evento unlabeled documentation para
evento synchronize '' para
evento edited '' para

# Quien ponga la etiqueta tiene que saber qué commit se ha revisado
aviso=$(ACTION=synchronize LABEL='' bash "$here/cambios-delicados.sh" "$base" HEAD || true)
if [[ $aviso == *"solo se pone después de una revisión que nombre este commit exacto: $(git rev-parse HEAD)"* ]]; then echo 'bien  el mensaje pide una revisión del commit exacto'
else echo 'MAL   el mensaje no pide una revisión del commit exacto'; failed=1; fi

# Cambiar la rama de destino es "edited": los dos flujos tienen que repetirse
for flujo in cambios-delicados pruebas; do
  if grep -qE '^    types: \[.*\bedited\b.*\]' "$here/../workflows/$flujo.yml"; then echo "bien  $flujo.yml se repite con edited"
  else echo "MAL   $flujo.yml no se repite con edited"; failed=1; fi
done
# Si un archivo de la lista se borra o cambia de nombre, dejaría de pedir revisión sin avisar
bash "$here/cambios-delicados.sh" --lista > "$repo/.git/lista"
faltan() { local f; while IFS= read -r f; do [[ -e $1/$f ]] || echo "$f"; done < "$repo/.git/lista"; }
falta=$(faltan "$here/../..")
if [[ -s $repo/.git/lista && -z $falta ]]; then echo 'bien  toda la lista existe'
else echo 'MAL   en la lista de cambios-delicados.sh hay archivos que ya no existen:'; printf '%s\n' "$falta"; failed=1; fi
while IFS= read -r f; do if [[ $f == */ ]]; then mkdir -p "$repo/copia/$f"; else mkdir -p "$repo/copia/$(dirname "$f")"; echo a > "$repo/copia/$f"; fi; done < "$repo/.git/lista"
mv "$repo/copia/backend/v2/services/stripe.js" "$repo/copia/backend/v2/services/pagos.js"; mv "$repo/copia/backend/v2/routers" "$repo/copia/backend/v2/rutas"
rm -f "$repo"/copia/backend/v2/utils/{accountOwner,requester,quota,passwordAttempts,imageQuota}.js
if [[ $(faltan "$repo/copia" | sort | tr '\n' ' ') == 'backend/v2/routers/ backend/v2/services/stripe.js backend/v2/utils/accountOwner.js backend/v2/utils/imageQuota.js backend/v2/utils/passwordAttempts.js backend/v2/utils/quota.js backend/v2/utils/requester.js ' ]]; then echo 'bien  se nota un archivo o una carpeta con otro nombre'
else echo 'MAL   no se nota un archivo o una carpeta con otro nombre'; failed=1; fi
exit "$failed"
