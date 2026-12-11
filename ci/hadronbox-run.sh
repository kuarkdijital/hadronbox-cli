#!/usr/bin/env bash
# Kuark CI — hadronbox çalıştırıcısı (https://hadronbox.tr/docs/ci). Repo içinde: ci/hadronbox-run.sh
# Bu dosya projeye göre DEĞİŞTİRİLMEZ; projeye özgü komutlar ci/hadronbox-remote.sh'tadır.
#
# Woodpecker adımında (CI runner'da) çalışır:
#   1. Geçici bir hadronbox makinesi açar (adı .hadronbox-machine dosyasına yazılır)
#   2. Çalışma ağacını .git dahil tar arşivi olarak makineye gönderir (makinede repo token'ı gerekmez)
#   3. Uzak betiği gönderip çalıştırır; çıktı CI loguna akar, çıkış kodu aynen döner
#   4. Çıkışta makineyi siler (adım öldürülürse `--temizle` adımı siler)
#
# Kullanım:
#   bash ci/hadronbox-run.sh [uzak-betik]     # varsayılan: ci/hadronbox-remote.sh
#   bash ci/hadronbox-run.sh --temizle        # temizlik adımı: .hadronbox-machine'deki makineyi siler
#
# Ortam:
#   HADRONBOX_API_KEY   CI'da zorunlu — Woodpecker secret'ı `hadronbox_api_key` (hadronbox.tr/panel/ci'de üretilen CI anahtarı)
#   HB_SNAPSHOT         önceden hazırlanmış snapshot (paketler kurulu → hızlı başlangıç). Boşsa HB_TOOLS kurulur
#   HB_TOOLS            makineye kurulacak araçlar, boşlukla (varsayılan: node). Ör. "node claude-code"
#   HB_SIZE             small | medium (varsayılan: medium = 2 vCPU / 4 GiB)
#   HB_TIMEOUT          uzak komut zaman aşımı, saniye (varsayılan 1500; en çok 3600). Woodpecker repo timeout'undan kısa olmalı
#   HB_CLI_VERSION      hadronbox CLI sürümü (varsayılan 0.7.0)
set -euo pipefail

HB_CLI="hadronbox@${HB_CLI_VERSION:-0.7.0}"
STATE=".hadronbox-machine"
hb() { npx -y --loglevel=error "$HB_CLI" "$@"; }

# CI'da anahtar zorunlu; yerelde `hb login` profili de olur (geliştirici kendi makinesinden deneyebilir)
if [ -z "${HADRONBOX_API_KEY:-}" ] && [ -n "${CI:-}" ]; then
  echo "hadronbox: HADRONBOX_API_KEY yok — ci.kuark.tr → repo → Secrets → hadronbox_api_key (olaylar: push, pull_request, manual)" >&2
  exit 3
fi

if [ "${1:-}" = "--temizle" ]; then
  [ -s "$STATE" ] || { echo "hadronbox: silinecek makine yok"; exit 0; }
  name="$(cat "$STATE")"
  hb rm "$name" --yes >/dev/null 2>&1 && echo "hadronbox: $name silindi" || echo "hadronbox: $name zaten yok"
  rm -f "$STATE"
  exit 0
fi

REMOTE="${1:-ci/hadronbox-remote.sh}"
[ -f "$REMOTE" ] || { echo "hadronbox: uzak betik bulunamadı: $REMOTE" >&2; exit 2; }

# Makine adı: küçük harf, rakam, tire. Yeniden denemede çakışmasın diye rastgele ek.
repo="$(printf '%s' "${CI_REPO_NAME:-$(basename "$PWD")}" | tr '[:upper:]' '[:lower:]' | tr -c 'a-z0-9' '-' | cut -c1-18 | sed 's/-*$//')"
rnd="$(od -An -N2 -tx1 /dev/urandom | tr -d ' \n')"
name="ci-${repo}-${CI_PIPELINE_NUMBER:-yerel}-${rnd}"

tmp="$(mktemp -d)"
cleanup() {
  local rc=$?
  if [ -s "$STATE" ]; then
    hb rm "$name" --yes >/dev/null 2>&1 && rm -f "$STATE" && echo "hadronbox: $name silindi" \
      || echo "hadronbox: UYARI — $name silinemedi; 'hb ls' ile kontrol edin" >&2
  fi
  rm -rf "$tmp"
  exit $rc
}
trap cleanup EXIT
trap 'exit 130' INT TERM

# 1. Makine
args=(create "$name" --size "${HB_SIZE:-medium}" --idle-timeout 15)
if [ -n "${HB_SNAPSHOT:-}" ]; then
  args+=(--from-snapshot "$HB_SNAPSHOT")
else
  for t in ${HB_TOOLS:-node}; do args+=(--tool "$t"); done
fi
echo "hadronbox: $name açılıyor${HB_SNAPSHOT:+ (snapshot: $HB_SNAPSHOT)}"
printf '%s\n' "$name" > "$STATE"
hb "${args[@]}" >/dev/null

# 2. Araçlar arka planda kurulur; hazır olmalarını bekle (en çok 5 dk)
if [ -z "${HB_SNAPSHOT:-}" ]; then
  for i in $(seq 1 60); do
    st="$(hb tools ls "$name" --json 2>/dev/null | node -e '
      let s = ""; process.stdin.on("data", d => s += d).on("end", () => {
        let a = []; try { a = JSON.parse(s); } catch { return console.log("bekle"); }
        if (a.some(t => t.errorCode || t.state === "error" || t.state === "failed")) return console.log("hata:" + JSON.stringify(a));
        console.log(a.every(t => t.state === "ready") ? "hazir" : "bekle");
      });')" || st="bekle"
    case "$st" in
      hazir) break ;;
      hata:*) echo "hadronbox: araç kurulumu başarısız ${st#hata:}" >&2; exit 125 ;;
    esac
    [ "$i" -eq 60 ] && { echo "hadronbox: araçlar 5 dakikada hazır olmadı" >&2; exit 125; }
    sleep 5
  done
fi

# 3. Kaynak: Woodpecker'ın klonladığı çalışma ağacı, .git dahil (sığ klon olduğu gibi taşınır; `git bundle` sığ
#    klondan açılamıyor). Makinede repo token'ı gerekmez. .git bir dosyaysa (git worktree) commit'lenmiş HEAD klonlanır.
src="."
if [ -f .git ]; then git clone -q --no-local "$PWD" "$tmp/src"; src="$tmp/src"; fi
COPYFILE_DISABLE=1 tar -czf "$tmp/src.tgz" -C "$src" --exclude=./node_modules --exclude="./$STATE" .
size=$(wc -c < "$tmp/src.tgz")
[ "$size" -lt 100000000 ] || { echo "hadronbox: kaynak arşivi 100 MB sınırını aşıyor ($size B); clone depth'i düşürün" >&2; exit 125; }
for i in $(seq 1 20); do
  hb cp "$tmp/src.tgz" "$name:src.tgz" >/dev/null 2>&1 && break
  [ "$i" -eq 20 ] && { echo "hadronbox: kaynak makineye kopyalanamadı" >&2; exit 125; }
  sleep 3
done
hb cp "$REMOTE" "$name:ci-remote.sh" >/dev/null

# 4. Çalıştır. Komutlar betik dosyasında: hadronbox'ın güvenlik taraması satır içi komutlarda
#    "5432:5432", "pnpm@9" gibi ifadeleri ağ adresi sanıp engelliyor (COMMAND_BLOCKED).
echo "hadronbox: $REMOTE çalışıyor (zaman aşımı ${HB_TIMEOUT:-1500} sn)"
set +e
# `sleep 1`: CLI 0.7.0 exec, akış bağlanmadan önce basılan ilk stdout satırlarını kaybediyor (bkz. references/hadronbox-ci.md).
hb exec "$name" --timeout "${HB_TIMEOUT:-1500}" -- 'sleep 1 && bash ci-remote.sh'
rc=$?
set -e
[ "$rc" -eq 125 ] && echo "hadronbox: komut başlatılamadı veya bağlantı koptu (125)" >&2
exit "$rc"
