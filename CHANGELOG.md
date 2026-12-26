# Değişiklik günlüğü

Bu dosyadaki önemli değişiklikler sürüm sırasıyla yazılır. Biçim [Keep a Changelog](https://keepachangelog.com/tr-TR/1.1.0/), sürümler [SemVer](https://semver.org/lang/tr/).

## [0.8.0] - 2026-12-26

- **Adlandırılmış diskler — `hb disk ls | show <disk> | create <ad> [--size 20|50|100] | grow <disk> <20|50|100> | rename <disk> <yeni-ad> | rm <disk> [--confirm <ad> | --yes]`:** Makine silinse de kalan diskleri yönetir. `ls` ad, boyut, durum, takılı makine, aylık tahmini ve hesabın disk sınırını gösterir (takım sahibi/yöneticisi diğer üyelerin disklerini de görür). `<disk>` ad ya da `vol_…` kimliği olabilir. `rm` takılı diski silmez; terminalde diskin adını yazdırarak onay ister, betiklerde `--confirm <ad>` ya da `--yes`. `--json` her komutta.
- **`hb create … --disk <disk>` / `--new-disk <ad> [--disk-size 20|50|100]`:** Makineyi var olan bir diske takarak ya da yeni bir disk açarak oluşturur; disk `/workspace`'e bağlanır. Disk olmadan açılan makinede "geçici disk" uyarısı çıkar (makine silinince `/workspace` gider).
- **`hb disk` (argümansız):** Diskler açık hesapta listeyi, değilse eski ana disk görünümünü gösterir. `disks:read` kapsamı olmayan eski API anahtarlarında da eski görünüm çalışır.
- **`hb disk grow <boyut>`** (tek argüman) ana diski büyütmeyi sürdürür; diskler açıkken kullanımdan kaldırma notu ve yeni biçimi yazar. Eski disk uçları 26 Mart 2027'de kapanacak.
- **`hb connect claude`:** Claude Code girişini hesabına bir kez bağlar. Komut claude.ai onay adresini yazar; orada yetkilendirdikten sonra gösterilen kodu yapıştırırsın (kod ekrana basılmaz). Etkileşimsiz kullanımda adres yazılır, kod sonra `--code-stdin` ile verilir. Bağlantıdan sonra Claude Code, tek üyeli kuruluşlarda kendi özel makinelerinde girişsiz açılır; ajan çalıştırmaları ve API anahtarıyla açılan makineler girişi almaz.
- **`hb connections [--json]`:** Bağlantılarını listeler (durum, hesap e-postası, son yenileme). Token hiçbir zaman gösterilmez.
- **`hb disconnect claude [--yes]`:** Bağlantıyı keser; çalışan makinelerdeki giriş dosyası kaldırılır.
- **Hata mesajları:** Disk (`DISK_*`, `INVALID_DISK_NAME`, `PLAN_LIMIT_DISK*`), Claude bağlantısı (`CLAUDE_*`) ve uygulama şablonları (`APP_*`) için Türkçe/İngilizce mesajlar. Sunucudan gelen disk ve makine adlarındaki kontrol karakterleri ekrana basılmadan temizlenir.
- **Bilinen sınırlar:** `hb ls` tablosunda disk sütunu yok (`--json`'da var). Adı yalnız rakamdan oluşan bir disk (`50`) `hb disk grow 50`'de eski biçim sayılır; iki argümanla ya da kimlikle yaz. Diskler güncel API'yi ister.

## [0.7.0] - 2026-12-09

- **`hb ssh-config [--machine <ad>] [--write] [--yes]`:** VS Code Remote-SSH, Cursor ve JetBrains Gateway için SSH kurulumu. Anahtar yoksa `~/.hb/ssh/id_ed25519` üretir (`ssh-keygen` gerekmez, Windows'ta da çalışır) ve hesaba kaydeder. Makinelerin host anahtarlarını `~/.hb/ssh/known_hosts` dosyasına sabitler ve her makine için `Host hb-<ad>` bloğu yazar (`StrictHostKeyChecking yes`, `IdentitiesOnly yes`, `ForwardAgent no`). `--write` onayla `~/.ssh/config` başına tek `Include ~/.hb/ssh/config` satırı ekler. `--machine` yalnız o makinenin kaydını yeniler, diğerleri kalır.
- **`hb ssh <ad> [-- <komut>]`:** Duraklatılmış makineyi devam ettirir ve sistem `ssh`'ı ile bağlanır. Çıkış kodu ssh'ınkidir; CLI hataları 125.
- **`hb ssh-proxy <ad|id>`:** ssh `ProxyCommand`'i (`hb ssh-config` yazar; elle çağrılmaz). Host anahtarı uyuşmazsa bağlanmaz; makine hazırlanırken 60 sn'ye kadar bekler; bağlantı 3 saat sonra kapanır, yeniden bağlanmayı ssh ya da editör yapar.
- **`hb ssh-keys ls | add <dosya|-> [--name] | rm <kimlik|ad|parmak izi> [--yes]`:** Hesaptaki SSH açık anahtarları. Özel anahtar gönderilmez.
- **Hata kodları:** `SSH_*` (ör. `SSH_HOST_KEY_MISMATCH`, `SSH_NOT_SUPPORTED`, `SSH_NO_MACHINES`, `SSH_KEY_FILE_*`), `AMBIGUOUS_SSH_KEY`; SSH kapalıyken "SSH erişimi şu an kapalı" mesajı. Masaüstü otomasyonu için `DESKTOP_AUTOMATION_DISABLED`, `DESKTOP_NOT_AVAILABLE`, `DESKTOP_AUTOMATION_UNSUPPORTED` mesajları eklendi.
- **Bilinen sınırlar:** SSH güncel API'yi ve yeni imajla açılmış bir makine ister (eski makinede `SSH_NOT_SUPPORTED`: makineyi yeniden oluştur). Node.js 22+ ve OpenSSH istemcisi gerekir.

## [0.6.0] - 2026-12-06

- **`hb schedules add-agent <ad> --cron <cron> --repo <adres> --task <metin|@dosya> --agent <ajan>`:** Zamanlanmış ajan işi. Her çalışmada yeni bir makinede ajan çalıştırması açılır, iş bitince makine silinir; kredi ve harcama sınırı her seferinde denetlenir. `--branch`, `--secret <AD>` (tekrarlanabilir), `--size`, `--timeout <dk>` seçenekleri var. En kısa aralık 1 saat; organizasyon başına sınır komut işleriyle ortak 5. Ajan işi adıyla anılır (`hb schedules run|rm|enable|disable|runs <ad>`).
- **`hb schedules ls --agent`:** Ajan işlerini repo ve ajanla listeler. `hb schedules runs` ajan işlerinde ajan çalıştırması kimliğini ve açılan PR'ı gösterir (`hb runs show <id>`).
- **Hata kodları:** `SCHEDULE_AGENT_DISABLED` eklendi; geçersiz zamanlama mesajı ajan işlerindeki 1 saatlik sınırı da söyler.
- **Bilinen sınırlar:** `add-agent` ve `ls --agent` güncel API'yi ister.

## [0.5.0] - 2026-12-06

- **`hb schedules ls | add | rm | run | runs | enable | disable | trigger-token`:** Makinede belirli saatlerde (cron, İstanbul saati, en kısa aralık 15 dk) ya da dışarıdan bir POST ile komut çalıştırır; iş `sch_…` kimliği ya da `<makine>/<iş adı>` ile anılır. `add --cron --timeout <dk> -- <komut>`, `runs --output`, `rm --yes`, `trigger-token` token'ı yalnız bir kez verir. Organizasyon başına en çok 5 iş, yeni organizasyonlarda ilk 7 gün kapalı, üst üste 3 başarısız çalıştırma işi devre dışı bırakır. Yazma işlemleri owner/admin ve `schedules:write` kapsamı ister; güncel API ister.
- **`hb run` ve `hb runs ls | show | cancel | logs`:** Tek tıkla ajan çalıştırma. `hb run --repo <adres> --agent <claude-code|codex|gemini-cli|aider|opencode> --task "…"` (ya da `--task @dosya`) herkese açık bir repoyu yeni bir makinede seçilen yapay zekâ CLI'ıyla çalıştırır; `--secret <ad>` (tekrarlanabilir) organizasyondaki secret'ı adıyla makineye verir, `--size`, `--timeout <dk>`, `--destroy`; `--follow` çıktıyı akıtır ve bitince çıkar (başarılıysa 0, değilse 6). `runs ls --status --agent --limit`, `runs logs` (secret değerleri `***`), `runs cancel` iptal. Organizasyon başına aynı anda en çok 5 bitmemiş çalıştırma. `agent_runs:read` / `agent_runs:write` kapsamı ister; güncel API ister.
- **`hb machines create --from-snapshot <id|ad> --count <n> [--prefix <ön ek>] [--partial]`, `hb run --agents <ajan,ajan,…>` ve `hb runs compare <grup>`:** Snapshot'tan çoğaltma ve paralel çalışma. `--count` (1–10) aynı snapshot'tan tek istekte birden çok makine açar (ad `<ön ek>-1`, `-2` …); makine sınırı, bakiye ve harcama sınırı önceden denetlenir, hepsi sığmıyorsa hiçbiri açılmaz ve istenen / açılabilen sayı yazılır; `--partial` sığan kadarını açar, açılamayanlar listelenir ve çıkış kodu 6 olur; saatlik tahmini maliyet stderr'e yazılır. `hb run --agents claude-code,codex` (2–4 farklı ajan) aynı görevi her ajana ayrı makinede verir ve bir karşılaştırma kimliği (`rgrp_…`) yazar; toplam kapasite önceden denetlenir, sıraya alma yoktur, `--follow` ile birlikte kullanılamaz. `hb runs compare <grup>` ajanları yan yana gösterir: durum, süre, tahmini maliyet, değişen dosya, değişiklik özeti, çıkış kodu, makine. `agent_runs:read` / `agent_runs:write` kapsamı ister; güncel API ister.
- **Hata kodları:** `SCHEDULE_*`, `TRIGGER_*`, `AGENT_RUNS_DISABLED`, `AGENT_RUN_*` (`AGENT_RUN_GROUP_NOT_FOUND` dahil), `REPO_URL_INVALID` eklendi; çoğaltma ve karşılaştırma reddi `PLAN_LIMIT_MACHINES` / `CREDIT_INSUFFICIENT` / `BUDGET_EXCEEDED` ile `details { requested, remaining }` taşır.
- **Bilinen sınırlar:** `run`, `runs`, `schedules` ve `--count` güncel API'yi ister (eski API'de 404). `hb run` yalnız herkese açık repoları ya da organizasyona bağlı GitHub App kurulumundaki repoları açabilir.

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
