# Değişiklik günlüğü

Bu dosyadaki önemli değişiklikler sürüm sırasıyla yazılır. Biçim [Keep a Changelog](https://keepachangelog.com/tr-TR/1.1.0/), sürümler [SemVer](https://semver.org/lang/tr/).

## [0.2.0] - 2026-11-29

## Yeni komutlar

- **`hb exec <ad> -- <komut>`:** Makinede komut çalıştırır. Çıktıyı (stdout ve stderr) çalışırken akıtır ve uzak komutun çıkış koduyla biter; CI adımları komut başarısız olunca kırmızı döner. `--timeout <sn>` (1–3600) ile süre sınırı konur; `--json` ile sonuç tek belge olarak alınır.
- **`hb ports ls | expose | rm | token`:** Makinedeki önizleme portlarını listeler, dışarı açar, kapatır ve portlara erişim anahtarı üretir.

## Hata kodları

- Panel API'sinin döndürdüğü tüm hata kodları için artık Türkçe ve İngilizce bir mesaj gösterilir.
- Çıkış kodları: `2` kullanım, `3` kimlik/yetki, `4` bulunamadı, `5` plan/kota, `6` geçersiz durum, `7` ağ, `8` CLI sürümü desteklenmiyor, `125` CLI tarafı hata (`exec`), `130` kullanıcı iptali.

## Bilinen sınırlar

- Etkileşimli kabuk (`hb sh`) henüz yok; makinenin terminaline panelden bağlanılır.
- `exec` çalışırken Ctrl+C ile iptal etmek uzaktaki komutu durdurmaz; komut makinede sürebilir. CI'da makineyi her durumda silen bir adım kullan.
- `exec` stdin iletmez.

## Dokümantasyon

- CI rehberi (GitHub Actions ve diğer CI sistemleri için örnekler) `npx -y hadronbox@0.2.0 exec` ile yeniden yazıldı; ayrı bir betik gerekmez. Gerekli anahtar kapsamı `machines:exec`.

## [0.1.0] - 2026-11-22

- hadronbox 0.1.0. Sürüm notları: https://github.com/kuarkdijital/hadronbox-cli/releases/tag/v0.1.0
