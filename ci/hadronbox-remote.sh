#!/usr/bin/env bash
# Kuark CI — hadronbox makinesinde çalışan kontroller. Repo içinde: ci/hadronbox-remote.sh
# ci/hadronbox-run.sh bu dosyayı makineye kopyalayıp çalıştırır. Projeye göre yalnız "AYARLAR" ve "KONTROLLER"i düzenleyin.
#
# Makine: Ubuntu 24.04, kullanıcı `sandbox`, parolasız sudo, çalışma dizini /workspace.
# Docker kurulu ama konteyner çalıştırmıyor → Postgres/Redis apt ile makinenin kendisine kurulur.
# CI yalnız kontrol yapar (lint, typecheck, test). Deploy adımı EKLEMEYİN; deploy'u Hadron'un GitHub entegrasyonu yapar.
# Aşağıdaki veritabanı kullanıcı/şifresi yalnız bu geçici makinedeki test veritabanına aittir, gerçek bir secret değildir.
set -euo pipefail

# ── AYARLAR ──────────────────────────────────────────────────────────────────
NODE_MAJOR=20      # package.json engines.node ">=20": desteklenen en düşük sürümde test
POSTGRES=0         # veritabanı yok
REDIS=0            # Redis yok
export NODE_ENV=test CI=true
# ─────────────────────────────────────────────────────────────────────────────

export DEBIAN_FRONTEND=noninteractive LANG=C.UTF-8 LC_ALL=C.UTF-8
bolum() { printf '\n── %s\n' "$*"; }
apt_kur() {  # yalnız eksik paketleri kurar (snapshot'ta kuruluysa atlar)
  local eksik=() p b shim=()
  for p in "$@"; do dpkg -s "$p" >/dev/null 2>&1 || eksik+=("$p"); done
  [ ${#eksik[@]} -eq 0 ] && return 0
  # hadronbox imajında su/chfn/chsh yok; postgresql-common gibi paketlerin kurulum betikleri bunları çağırır.
  # Kurulum süresince geçici olarak bağla (su → runuser, diğerleri → true), sonra kaldır. /usr/bin'e konur:
  # adduser PATH'i /bin:/usr/bin:/sbin:/usr/sbin'e indirger, /usr/local altını görmez.
  for b in su chfn chsh; do
    command -v "$b" >/dev/null 2>&1 && continue
    if [ "$b" = su ]; then sudo ln -s /usr/sbin/runuser /usr/bin/su; else sudo ln -s /usr/bin/true "/usr/bin/$b"; fi
    shim+=("/usr/bin/$b")
  done
  sudo env DEBIAN_FRONTEND=noninteractive apt-get update -qq
  sudo env DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "${eksik[@]}" >/dev/null \
    || { echo "apt kurulumu başarısız:" >&2; sudo tail -25 /var/log/apt/term.log >&2; return 1; }
  [ ${#shim[@]} -eq 0 ] || sudo rm -f "${shim[@]}"
}

bolum "kaynak"
rm -rf /workspace/app && mkdir -p /workspace/app
tar -xzf /workspace/src.tgz -C /workspace/app --no-same-owner 2>/dev/null
cd /workspace/app
git log -1 --format='%h %s'

bolum "ortam"
if [ "$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" != "$NODE_MAJOR" ]; then
  sudo env PATH="$PATH" npx -y n "$NODE_MAJOR" >/dev/null 2>&1
  export PATH="/usr/local/bin:$PATH"
fi
pm="$(node -p 'const p=require("./package.json").packageManager||"pnpm@9"; p.split("+")[0]')"
command -v "${pm%%@*}" >/dev/null 2>&1 || sudo env PATH="$PATH" npm i -g "$pm" >/dev/null 2>&1
echo "node $(node -v) · $pm"

if [ "$POSTGRES" = 1 ]; then
  apt_kur postgresql
  sudo service postgresql start >/dev/null
  sudo -u postgres psql -qtAc "SELECT 1 FROM pg_roles WHERE rolname='kuark'" | grep -q 1 \
    || sudo -u postgres psql -qc "CREATE USER kuark WITH PASSWORD 'kuark' CREATEDB;"
  sudo -u postgres psql -qtAc "SELECT 1 FROM pg_database WHERE datname='kuark_test'" | grep -q 1 \
    || sudo -u postgres psql -qc "CREATE DATABASE kuark_test OWNER kuark;"
  echo "postgres hazır"
fi
if [ "$REDIS" = 1 ]; then
  apt_kur redis-server
  sudo service redis-server start >/dev/null
  redis-cli ping
fi

# ── KONTROLLER ───────────────────────────────────────────────────────────────
# hadronbox-cli: npm (package-lock.json), lint script'i yok. Eski GitHub Actions ci.yml ile aynı adımlar.
bolum "install";   npm ci --ignore-scripts --no-audit --no-fund
bolum "typecheck"; npm run typecheck
bolum "test";      npm test
bolum "build";     npm run build
bolum "smoke";     node dist/cli.js --version
bolum "paket";     npm run check:pack
# ─────────────────────────────────────────────────────────────────────────────

bolum "tamam"
