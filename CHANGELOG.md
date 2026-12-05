# Değişiklik günlüğü

Bu dosyadaki önemli değişiklikler sürüm sırasıyla yazılır. Biçim [Keep a Changelog](https://keepachangelog.com/tr-TR/1.1.0/), sürümler [SemVer](https://semver.org/lang/tr/).

## [0.4.0] - 2026-12-05

- **`hb services ls | add | edit | start | stop | restart | logs | rm`:** Makinede terminal açık kalmadan sürekli çalışan arka plan servislerini yönetir (ör. `opencode serve`); çökerse yeniden başlatılır, makine yeniden başlayınca geri gelir. `add --cwd --restart always|on-failure --disabled`, `logs --tail <bayt>`, `rm --yes`. Güncel API ve sunucu tarafı 0.3.0+ ister.
- **`hb disk` ve `hb disk grow <20|50|100>`:** Kalıcı `/workspace` diskinin boyutunu, seçenekleri ve 20 GB üstü fiyatı gösterir; diski büyütür (yalnız büyütme, veriler korunur; yeni boyut sonraki soğuk açılışta uygulanır). Güncel API ister; duraklatılmış makinede büyütme sunucu tarafı 0.4.0+ ister.
- **`hb credits budget ls | set | rm` ve `hb credits --machine <makine>`:** Organizasyon ya da makine için aylık harcama bütçesi (`--limit <TL>`, `--warn <yüzde>`, `--action pause|warn`; varsayılan %80 uyarı, %100 duraklat, kendiliğinden devam yok) ve makine başına bu ayki harcama / saatlik hız. Bakiye yaptırımından bağımsız; güncel API ister.
- **Makine boyutları:** `small` 2 vCPU/2 GiB (varsayılan), `medium` 2/4, `large` 4/8; masaüstü şablonu en az `medium` ister. `hb machines status` kalıcı disk boyutunu (bekleyen büyütme dahil) gösterir.
- **Yardım:** İngilizce yardımda kullanım satırları ve değer adları İngilizce yer tutucularla görünür; `hb whoami` İngilizce özeti "package" dilini kullanır.
- **`hb exec` taraması:** Güvenlik taramasına takılan komut `HTTP_ERROR` yerine `COMMAND_BLOCKED` ile biter; engellenen parçayı (ör. `12:00`) ve yanlış pozitifte çözüm yolunu (`hb sh` ya da `hb cp` + `hb exec <makine> -- sh betik.sh`) gösterir.
- **Hata kodları:** `PLAN_LIMIT_SERVICES`, `SERVICE_*`, `SERVICES_UNSUPPORTED`, `WORKSPACE_SIZE_NOT_ALLOWED`, `WORKSPACE_SHRINK_REFUSED`, `WORKSPACE_GROW_UNAVAILABLE`, `DESKTOP_SIZE_TOO_SMALL`, `COMMAND_BLOCKED`, `BUDGET_EXCEEDED`, `BUDGET_NOT_FOUND`, `BUDGET_EXISTS` eklendi.
- **Bilinen sınırlar:** `services` ve `disk` güncel API'yi ister (eski API'de 404 / `SERVICES_UNSUPPORTED`); servis makineyi uyanık tutmaz.

## [0.3.0] - 2026-12-01

- **`hb sh <ad> [-- <komut>]`:** Makinede etkileşimli terminal açar (panel terminaliyle aynı oturum). Ctrl+C dahil tüm tuşlar makineye gider, pencere boyutu makineye bildirilir; CLI uzaktaki kabuğun ya da komutun çıkış koduyla biter (sinyalle ölümde 128 + sinyal). Bağlantı koparsa iki dakikaya kadar yeniden bağlanır; duraklatılmış makine devam ettirilir. Çıkışta oturum kapatılır. Node.js 22 veya üstü ister.
- **`hb cp [-r] <kaynak> <hedef>`:** Bilgisayarla makine (`<makine>:<yol>`, `/workspace` içi) arasında dosyaları bayt bayt kopyalar; `-r` dizini `tar` ile taşır. Dosya başına sınır 100 MB (bazı makinelerde geçici olarak 8 MB; aşılırsa CLI geçerli sınırı söyler). Makine çalışıyor olmalıdır.
- **`hb exec`:** Çıktı birebir aktarılır (düz `\n` metni artık satır sonuna dönüşmez). Ctrl+C, CLI çıkmadan önce makinedeki komutu da durdurur (ikinci Ctrl+C hemen çıkar; çıkış kodu yine 130).
- **Hata kodları:** `sh` için `SH_*` ve `TERMINAL_*`, `cp` için `CP_*` kodları eklendi; terminal sınırı mesajı açık bir oturumu kapatmayı önerir.
- **Bilinen sınırlar:** `hb sh` stdin'in terminal olmasını ister (betiklerde `hb exec`), `--json` yok. `hb cp` ve `exec` iptali güncel API'yi ister.

## [0.2.0] - 2026-11-30

- **`hb exec <ad> -- <komut>`:** Makinede komut çalıştırır; çıktıyı canlı akıtır ve uzak komutun çıkış koduyla biter (CI adımları için). `--timeout <sn>` (1–3600), `--json`.
- **`hb ports ls | expose | rm | token`:** Önizleme portlarını listeler, açar, kapatır ve erişim anahtarı üretir (yalnız özel erişim).
- **`hb snapshots ls | create | rm`:** Makinenin diskinin anlık görüntüsünü alır ve yönetir; `create --wait` hazır olana kadar bekler. **`hb machines create --from-snapshot <ad|id>`** ile snapshot'tan makine açılır.
- **`hb tools`:** Makineye araç ekler (Node.js, Python, Go, Rust, Claude Code, Codex, Gemini CLI, Copilot CLI, Aider, OpenCode) ve kurulum durumunu gösterir; `hb machines create --tool` ile açılışta seçilir.
- **`hb credits` ve `hb credits ledger`:** TL bakiyeni, harcama hızını, tahmini kalan süreyi ve bakiye hareketlerini gösterir.
- **`hb config` ve `hb machines set`:** Varsayılanları ve makine ayarlarını (otomatik duraklatma, boşta bekleme süresi) yönetir.
- **Hata mesajları:** Tüm API hata kodları için Türkçe ve İngilizce mesaj; paket/limit mesajları (makine, boyut, disk, port, terminal) kullanılan ve sınır değerini gösterir. Bakiye yetersizse panelde bakiyeni görme bağlantısı verilir.
- **Çıkış kodları:** `2` kullanım, `3` kimlik/yetki, `4` bulunamadı, `5` paket/kota/bakiye, `6` geçersiz durum, `7` ağ, `8` CLI sürümü desteklenmiyor, `125` CLI tarafı hata (`exec`), `130` kullanıcı iptali.
- **Bilinen sınırlar:** Etkileşimli kabuk (`hb sh`) yok, makinenin terminaline panelden bağlanılır. `exec` stdin iletmez; Ctrl+C uzaktaki komutu durdurmaz, CI'da makineyi her durumda silen bir adım kullan.

## [0.1.0] - 2026-11-22

- hadronbox 0.1.0. Sürüm notları: https://github.com/kuarkdijital/hadronbox-cli/releases/tag/v0.1.0
