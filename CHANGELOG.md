# Değişiklik günlüğü

Bu dosyadaki önemli değişiklikler sürüm sırasıyla yazılır. Biçim [Keep a Changelog](https://keepachangelog.com/tr-TR/1.1.0/), sürümler [SemVer](https://semver.org/lang/tr/).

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
