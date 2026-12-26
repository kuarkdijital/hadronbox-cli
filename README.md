# hadronbox

hadronbox.tr makineleri için komut satırı aracı. Paket adı `hadronbox`, komut adları `hadronbox` ve kısa hali `hb`.

```sh
npx hadronbox --help
hb help exit-codes
```

Node.js 20 veya üstü gerekir. Çalışma zamanında bağımlılığı yoktur. Telemetri yoktur. Daha eski bir Node.js ile
çalıştırırsan CLI açılmadan önce `kod: UNSUPPORTED_NODE` hatası (çıkış 1) verir; `--json` ile bu hata da JSON olarak
yazılır.

## Giriş

```sh
hb login                                  # terminalde gizli istemle anahtar sorar
hb login --with-api-key < anahtar.txt     # anahtarı stdin'den okur
echo "$HB_KEY" | hb login --with-api-key --profile ci
hb whoami
hb logout
```

`hb login` anahtarı şu sırayla arar:

1. `--with-api-key` verildiyse stdin'den okur (terminaldeyse gizli istemle sorar).
2. `HADRONBOX_API_KEY` tanımlıysa anahtarı `GET /me` ile doğrular ama **kaydetmez** (gh deseni). Ne diske ne
   anahtar zincirine yazılır, `config.json` da değişmez. Kaydetmek için değişkeni kaldırıp
   `hb login --with-api-key` kullan.
3. Terminaldeyse gizli istemle sorar.
4. Hiçbiri yoksa `kod: MISSING_API_KEY` (çıkış 2) döner. Bayrak verilmeden stdin okunmaz; açık kalmış bir pipe
   login'i bekletmez.

Anahtar hiçbir zaman argv'den alınmaz. Önce yerelde biçim olarak kontrol edilir, sonra `GET /me` ile doğrulanır.
Geçersizse çıkış 3 döner ve hiçbir şey kaydedilmez. Doğrulanınca anahtar kaydedilir, profil `activeProfile` olur ve
anahtar doğrulandığı adrese bağlanır (`credentialOrigin`). Bu profil kayıtlı anahtarı başka bir adrese hiç
göndermez: çözülen API adresinin origin'i farklıysa `kod: CREDENTIAL_ORIGIN_MISMATCH` (çıkış 3) döner ve istek
yapılmaz. `HADRONBOX_API_KEY` bu kontrolün dışındadır.

Login profilin API adresini kendiliğinden değiştirmez. `HADRONBOX_API_URL` profilin adresinden farklıysa bir uyarı
verir. Terminalde açık onay ("bundan sonra bu adresi kullansın mı? (e/H)") verirsen adres profile yazılır.
Etkileşimsiz modda adres hiçbir zaman yazılmaz; kalıcı ayar için `hb config set apiUrl <adres>` kullan (aşağıda "Ayarlar"). Config
yazılamazsa login geri alınır ve önceki anahtar yerine konur. API anahtarını panelden oluşturursun:
https://hadronbox.tr/panel/api-anahtarlari. Tarayıcıyla giriş (cihaz akışı) sonraki bir sürümde gelecek.

`hb logout` profilin kayıtlı anahtarını yerelden siler (anahtar zinciri ve dosya). Panelden oluşturulmuş anahtar
sunucuda geçerli kalır; iptal etmek için paneli kullan. `hb whoami` e-posta, organizasyon, paket, makine kotası,
anahtarın adını ve anahtarın nereden geldiğini gösterir.

Komutlar kimlik bilgisini şu sırayla arar:

1. `HADRONBOX_API_KEY` ortam değişkeni (`hb_live_…`). CI ve AI ajanları için önerilen yol budur.
2. Profilin kayıtlı anahtarı. `hb login` bunu önce işletim sisteminin anahtar zincirine yazar, olmazsa `0600` izinli
   dosyaya (bu durumda bir kez uyarı verir).

API anahtarı komut satırı argümanı olarak kabul edilmez. `--api-key` gibi bir bayrak ya da `hb_live_` içeren bir
argüman verirsen komut çıkış kodu 2 ile reddedilir, çünkü argümanlar kabuk geçmişine ve süreç listesine düşer.
CLI kendi yazdığı hiçbir çıktıda anahtarı göstermez, gerekirse `hb_live_••••<son4>` biçiminde maskeler. API adresindeki
kullanıcı adı ve parola da hata mesajlarında `***@` olarak gizlenir.

## Makineler

```sh
hb machines ls [--status running]         # tablo + kota; kısa yol: hb ls
hb machines create [ad] [--size small|medium|large] [--template <kod>] [--from-snapshot <id|ad>] [--disk <disk> | --new-disk <ad>] [--idle-timeout <dakika>] [--no-auto-pause]
hb machines status <ad>                   # durum, kaynaklar, boşta kalma, otomatik duraklatma
hb machines set <ad> [--idle-timeout <dakika>] [--auto-pause | --no-auto-pause]
hb machines pause <ad> [--hard [--yes]]   # takma ad: stop; --hard kalıcı durdurur (onay ister)
hb machines resume <ad>                   # takma ad: start; yalnız duraklatılmış (paused) makine
hb machines rm <ad> [--yes]               # takma ad: delete
```

- `machines` yerine `machine` veya `m` yazabilirsin. Alt komutlar üst düzeyde de çalışır: `hb ls`, `hb create`,
  `hb status`, `hb set`, `hb pause`, `hb resume`, `hb rm`.
- `<ad>` bir makine adı ya da `sbx_…` kimliğidir. Ad bulunamazsa `kod: MACHINE_NOT_FOUND` (çıkış 4) döner. Aynı adda
  birden çok makine varsa CLI tahmin yürütmez: kimlikleri listeler ve `kod: AMBIGUOUS_MACHINE` (çıkış 2) döner.
  Ad API yoluna her zaman kodlanmış tek bir parça olarak girer.
- `create` adı verilmezse `hb-<kelime>-NN` biçiminde bir ad üretir (çakışırsa yeniden dener). Başarıda stdout'a
  yalnız makinenin adı yazılır (`AD=$(hb create)`); `--json` ile tam nesne döner. Ad kuralı API ile aynıdır:
  `^[a-z0-9][a-z0-9-]{1,39}$`.
- `pause` veya `resume` uygun durumda olmayan bir makineye uygulanırsa durum adıyla birlikte açıklanır
  (`Makine zaten duraklatılmış: web`, `kod: INVALID_STATE`, çıkış 6).
- `rm` ve `pause --hard` / `stop --hard` geri alınamaz. İkisi de terminalde onay ister (`(e/H)`). Etkileşimsiz
  çalışırken `--yes` verilmezse `kod: CONFIRMATION_REQUIRED` (çıkış 2) döner ve hiçbir şey gönderilmez. Onaya
  "hayır" denirse çıkış 0 olur. Durdurulan (`stopped`) makine yeniden başlatılamaz, yalnız silinebilir; `resume`
  bunu açıkça söyler (`kod: INVALID_STATE`, çıkış 6). Düz `pause` / `stop` onay istemez, makine `resume` ile devam
  eder.
- Boşta durdurma: `--idle-timeout <dakika>` makinenin kendi boşta kalma süresidir; 5 ile paketin süresi
  arasında olmalı (beta paketi: en fazla 15). Dışında kalırsa `kod: IDLE_TIMEOUT_OUT_OF_RANGE` (çıkış 2) izin
  verilen aralıkla döner. `--no-auto-pause` yalnız paket izin veriyorsa çalışır; beta paketinde
  `kod: AUTO_PAUSE_REQUIRED` (çıkış 5) döner. En uzun kesintisiz çalışma sınırı (beta paketi: 6 saat) otomatik duraklatma
  kapalıyken de geçerlidir. Duraklatılmış makinenin nedeni `status` çıktısında görünür (elle, boşta, süre sınırı,
  hesap askıda).
- Limit hataları (çıkış 5) kullanılan / sınır sayısını gösterir (`Makine sınırına ulaştın (2/2).`). Ödemeler kapalıyken
  satın alma bağlantısı verilmez; daha yüksek limitlerin ücretli paketler açıldığında geleceği söylenir.
- `--json`: `ls` → `{ "machines": [...], "quota": { "used", "limit" } }`; `create`, `set`, `pause`, `resume`, `rm` → API'nin
  makine nesnesi; `status` → makine nesnesi + `envKeys`, `idleMinutes`, `autoPauseInMinutes`.

## Komut çalıştırma (`hb exec`)

```sh
hb exec <ad> [--timeout <sn>] -- <komut> [argüman...]
hb exec web -- ls -la
hb exec web --timeout 60 -- "npm test | tail -20"
```

- `--` sonrası makinede çalışır; çıktı akıtılır (stdout → stdout, stderr → stderr) ve CLI komutun çıkış koduyla
  biter. Tek argüman kabuk satırı sayılır (boru, `&&` çalışır); birden çok argüman tırnaklanarak olduğu gibi iletilir.
  stdin iletilmez; komut en çok 4000 karakter olabilir.
- `--timeout <sn>` (1–3600) komutu makinede sonlandırır; CLI bunu 125 + `reason: timeout` ile bildirir.
- API anahtarının `machines:exec` kapsamı gerekir. Yoğun sunucuda `SANDBOX_HOST_BUSY` gelirse bir süre sonra tekrar dene.
- Çıktı birebir aktarılır: metindeki `\n` gibi ters eğik çizgiler satır sonuna dönüşmez (0.3.0 ve güncel API ile;
  eski API'de eski kaçış biçimi okunur).

## Etkileşimli terminal (`hb sh`)

```sh
hb sh <ad> [-- <komut> [argüman...]]
hb sh web                     # makinede giriş kabuğu
hb sh web -- htop             # kabuk yerine bir komut
```

- Panel terminaliyle aynı terminal oturumunu açar (PTY). Yerel terminal ham kipe (raw) geçer: Ctrl+C, Ctrl+D ve
  tüm tuşlar makineye gider; kabuktan `exit` ile çıkarsın. Pencere boyutu değişince (SIGWINCH) makineye bildirilir.
- CLI, uzaktaki kabuğun ya da komutun çıkış koduyla biter (sinyalle ölümde 128 + sinyal). CLI tarafındaki hatalar
  125 ile biter (aşağıda "Uzak komut çıkış kodları").
- Çıkışta (normal çıkış, hata, SIGTERM/SIGHUP) oturum API'de kapatılır; böylece paketindeki eşzamanlı terminal
  sınırından hemen düşer. Sınır doluysa `PLAN_LIMIT_TERMINALS` (çıkış 125, sınıf 5) döner: açık bir oturumu
  (panel sekmesi ya da başka bir `hb sh`) kapat.
- Bağlantı koparsa CLI iki dakikaya kadar yeniden bağlanır ve kaldığı yerden devam eder. Duraklatılmış makine
  oturum açılırken devam ettirilir (bakiye yetmezse `CREDIT_INSUFFICIENT`).
- stdin bir terminal olmalıdır; değilse `SH_REQUIRES_TTY` döner (tek komut için `hb exec`). `--json` desteklenmez.
- Node.js 22 veya üstü gerekir (yerleşik WebSocket); Node.js 20'de `SH_WEBSOCKET_UNAVAILABLE` döner, diğer
  komutlar çalışır. API anahtarının `machines:exec` kapsamı gerekir.

## Editörle bağlan: SSH (`hb ssh-config`, `hb ssh`, 0.7.0)

```sh
hb ssh-config                 # anahtar, host anahtarları ve Host blokları (~/.hb/ssh)
hb ssh-config --write         # ~/.ssh/config başına tek "Include ~/.hb/ssh/config" satırı (onay sorar)
hb ssh web                    # sistemdeki ssh ile bağlan
hb ssh web -- uname -a        # tek komut
hb ssh-keys ls | add <dosya> | rm <ad>
```

- VS Code Remote-SSH, Cursor ve JetBrains Gateway makineyi `hb-<ad>` adıyla görür; `scp`, `sftp`, `rsync` ve `git`
  de aynı yoldan çalışır. Yeni bir makineden sonra `hb ssh-config` komutunu yeniden çalıştır.
- `hb ssh-config` anahtar yoksa `~/.hb/ssh/id_ed25519` oluşturur (Node.js ile, OpenSSH biçiminde; `ssh-keygen`
  gerekmez) ve hesabına ekler. Makinelerin host anahtarlarını `~/.hb/ssh/known_hosts` dosyasına sabitler
  (`StrictHostKeyChecking yes`; güven kökü API'nin TLS'idir). Her makine için `Host hb-<ad>` bloğu yazar.
  `ProxyCommand` mutlak `node` ve CLI yolunu kullanır; Dock'tan açılan bir editör de bulur. Windows'ta da çalışır.
- `--write` yalnız `~/.ssh/config` başına bir `Include` satırı ekler, başka satıra dokunmaz; satır zaten varsa bir şey
  yapmaz. Dosya sembolik bağsa değiştirilmez, eklenecek satır yazdırılır.
- `hb ssh-proxy`, ssh'ın `ProxyCommand`'idir; elle çalıştırılmaz. Bağlanmadan önce makinenin host anahtarını kayıtla
  karşılaştırır, uyuşmazsa bağlanmaz (`SSH_HOST_KEY_MISMATCH`). Makine hazırlanırken 60 sn'ye kadar bekler. Hatalar
  stderr'e tek satır yazılır.
- Editörün yeniden bağlanması, boşta kalıp az önce duraklatılmış bir makineyi uyandırmaz (`MACHINE_PAUSED_IDLE`).
  Editör penceresini yeniden yükle ya da `hb ssh <ad>` ile bağlan. `hb ssh` duraklatılmış makineyi önce açıkça devam
  ettirir.
- Bir bağlantı en fazla 3 saat sürer, sonra editör yeniden bağlanır. Anahtar silmek açık bağlantıyı kesmez.
- SSH erişimi ortamda kapalıysa `EDGE_UNAVAILABLE` döner ("SSH erişimi şu an kapalı"). Eski imajla açılmış makine
  bağlantıyı kabul etmez (`SSH_NOT_SUPPORTED`); makineyi yeniden oluştur.
- Node.js 22 veya üstü (yerleşik WebSocket) ve OpenSSH istemcisi gerekir. API anahtarının `machines:exec` kapsamı
  gerekir (`hb ssh-keys ls` için `machines:read`). Editörler kabuğun ortam değişkenlerini görmeyebilir: `hb login`
  ile kayıtlı giriş kullan.

## Dosya kopyalama (`hb cp`, 0.3.0)

```sh
hb cp [-r] <kaynak> <hedef>
hb cp ./main.py web:src/                  # bilgisayardan makineye (src/ dizinine)
hb cp web:/workspace/out/rapor.pdf ./     # makineden bilgisayara
hb cp -r ./proje web:                     # dizin → /workspace/proje
hb cp -r web:dist ./dist                  # makinedeki dizin → yerel dizin
```

- Taraflardan tam olarak biri `<makine>:<yol>` olmalıdır. Makine yolu `/workspace` içindedir: göreli yaz ya da
  `/workspace/` ile başlat; başka mutlak yollar ve `~` reddedilir (`CP_REMOTE_PATH_OUTSIDE_WORKSPACE`).
- Hedef `/` ile bitiyorsa ya da var olan bir dizinse dosya kendi adıyla içine kopyalanır; var olan dosyanın üzerine
  yazılır. İndirilen dosya önce geçici bir dosyaya yazılıp yerine taşınır (yarım dosya kalmaz).
- Sınır: dosya başına 100 MB (henüz güncellenmemiş bir sunucudaki makinede 8 MB; hata mesajı geçerli sınırı söyler).
  `-r` dizini `tar` ile sıkıştırıp tek parça taşır; sıkıştırılmış hâli aynı sınıra kadar olabilir ve bilgisayarında
  `tar` gerekir (Linux, macOS, Windows 10+ ile gelir).
- Makine çalışıyor olmalıdır; duraklatılmışsa `CP_MACHINE_NOT_RUNNING` (çıkış 6) döner: `hb resume <ad>`.
- API anahtarının `machines:exec` kapsamı gerekir. API anahtarıyla yapılan aktarımlar denetim kaydına bayt sayısıyla
  yazılır (yol ve içerik yazılmaz).

## Bakiye (`hb credits`)

Bakiyeni bu komutla görürsün; panelden de bakabilirsin: https://hadronbox.tr/panel/bakiye

```sh
hb credits                  # bakiye, durum, saatlik harcama, tahmini kalan süre, yakında dolacak paketler
hb credits ledger [--limit <n>]   # bakiye hareketleri, en yeni önce (1–100, varsayılan 20)
```

- `hb balance`, `hb credits` ile aynıdır; `--json` API nesnesini olduğu gibi yazar (tutarlar kuruş).
- Bakiye yaptırımı şu an kapalıdır: bakiye bitse de makineler duraklatılmaz. Açıldığında bakiye bitince çalışan makineler duraklatılır ve yeni makine açılamaz (`CREDIT_INSUFFICIENT`, çıkış kodu 5).

## Diskler (`hb disk`, 0.8.0)

Kalıcı diskler makineden bağımsızdır: makine silinince disk ve verisi kalır, yeni makineye takılabilir. Panelde:
https://hadronbox.tr/panel/diskler

```sh
hb disk                                  # disklerin (adlandırılmış diskler kapalıysa eski görünüm: ana disk boyutu)
hb disk ls                               # ad, boyut (bekleyen büyütme), durum, takılı makine, aylık tahmin, sınır
hb disk show <disk>                      # ayrıntı (kimlik, sahip, son yedek)
hb disk create <ad> [--size 20|50|100]   # yeni disk (varsayılan 20 GB)
hb disk grow <disk> <20|50|100>          # büyütme (yalnız büyür, veri korunur)
hb disk rename <disk> <yeni-ad>
hb disk rm <disk> [--confirm <ad> | --yes]   # adını yazarak onay ister
hb create web --disk <disk>                       # mevcut diski tak
hb create web --new-disk <ad> [--disk-size 50]    # makineyle birlikte yeni disk
```

- `<disk>` diskin adı ya da `vol_…` kimliğidir; ad API'de çözülür. Disk adı kuralı: `^[a-z0-9][a-z0-9-]{1,39}$`,
  kuruluşta benzersiz (`DISK_NAME_TAKEN`, çıkış 6).
- Disk seçilmeden açılan makine **geçici diskle** çalışır: makine silinince `/workspace` gider. CLI bunu stderr'de bir
  uyarı satırıyla söyler; `--json` çıktısında aynı bilgi `meta.warnings: ["EPHEMERAL_WORKSPACE"]` alanındadır.
  `--disk` ile `--new-disk` birlikte kullanılamaz; snapshot'tan açılan makineye disk seçilemez.
- `rm` terminalde diskin adını yazmanı ister (boş bırakmak iptal eder, farklı ad `DISK_CONFIRM_MISMATCH`, hiçbir şey
  silinmez). Etkileşimsiz çalışırken `--confirm <ad>` ya da `--yes` gerekir, yoksa `CONFIRMATION_REQUIRED` (çıkış 2).
  Takılı disk silinemez (`DISK_IN_USE`, çıkış 6; önce makineyi sil). API anahtarıyla silmek için anahtarda
  `disks:delete` kapsamı açıkça olmalı.
- Eski biçim `hb disk grow <boyut>` ana diskini büyütmeye devam eder (kullanımdan kalkıyor; yeni biçimi önerir).
- Hata kodları: `DISK_NOT_FOUND` (4), `DISK_NOT_OWNER` (3), `DISK_IN_USE` / `DISK_UNAVAILABLE` (6),
  `PLAN_LIMIT_DISKS` / `PLAN_LIMIT_DISK_STORAGE` (5), `DISKS_DISABLED` (diskler bu ortamda kapalıyken, 4).

## Önizleme portları (`hb ports`)

```sh
hb ports ls <ad>                      # açık portlar: port, erişim, etiket, adres
hb ports expose <ad> <port> [--label <metin>]   # özel önizleme adresi açar, adresi yazar
hb ports rm <ad> <port>               # adresi hemen kapatır
hb ports token <ad> <port> [--ttl <sn>]         # özel port için erişim anahtarı (60–86400 sn)
```

- Adres `https://<port>-<rastgele>.hbox.tr` biçimindedir ve özeldir: tarayıcıda panel girişiyle, betikte
  `X-Hadronbox-Preview-Token` başlığıyla (`hb ports token`) açılır. Anahtar stdout'a, geçerlilik süresi stderr'e yazılır.
- `expose` ve `token` için `machines:manage` kapsamı gerekir. Ayrılmış portlar (52, 5900–5999, 6080, 8052)
  `PORT_RESERVED`, plan sınırı `PLAN_LIMIT_PORTS`, zaten açık port `PORT_ALREADY_EXPOSED` döner.

## Snapshot'lar (`hb snapshots`)

```sh
hb snapshots ls                                   # ad, durum, boyut, kaynak makine
hb snapshots create <makine> --name <ad> [--wait] # arka planda alınır; --wait hazır/başarısız olana kadar bekler
hb snapshots rm <id|ad> [--yes]                   # takma ad: delete (onay ister)
hb machines create [ad] --from-snapshot <id|ad>   # snapshot'tan makine aç (--tool ile birlikte kullanılamaz)
```

- Snapshot makinenin tüm diskini (kurulu yazılımlar dahil) kopyalar; makine çalışır ya da duraklatılmış olmalıdır.
  Alma işlemi eşzamansızdır: komut `pending` durumunu yazıp döner, `--wait` ile hazır olana kadar beklenir.
- Hata kodları: `PLAN_LIMIT_SNAPSHOTS` (çıkış 5), `SNAPSHOT_NOT_FOUND` (4), `SNAPSHOT_NOT_READY` (6),
  `SNAPSHOTS_UNAVAILABLE` (snapshot alma kapalıyken), `--wait` sonunda başarısızlık için `SNAPSHOT_FAILED` (6).

## Makine araçları (`hb tools`)

Araçları makine oluştururken `--tool` ile seçersin; çalışan makineye `hb tools add` ile sonradan ekleyebilirsin.

```sh
hb machines create web --tool claude-code --tool node   # araçlarla oluştur (--tool tekrarlanabilir)
hb tools ls <ad>                      # araç başına durum: bekliyor, kuruluyor (%, adım), hazır (sürüm), başarısız
hb tools add <ad> <araç>...           # çalışan makineye araç ekle (arka planda kurulur)
hb tools retry <ad> <araç>            # başarısız kurulumu yeniden dene (araç başına en çok 3 tur)
```

- Gereken araçlar otomatik eklenir (ör. `claude-code` için `node`). Kurulum makineyi beklemez; makineye hemen bağlanabilirsin.
- Anlık görüntüden açılan makinede `--tool` verilmez (araçlar anlık görüntüyle gelir); sonradan `hb tools add` ile eklenir.
- Araçlara kendi hesabınla giriş yaparsın; anahtarlarını panelden Secrets ile verebilirsin.

## Arka plan servisleri (`hb services`)

Servis, makinede terminal açık kalmadan sürekli çalışan adlandırılmış bir komuttur (ör. `opencode serve`, bir dev
sunucusu, bir worker). Çökerse yeniden başlatılır; makine durup yeniden başlayınca kendiliğinden geri gelir.

```sh
hb services ls <makine>                                  # servisler: durum, süre, yeniden başlama, son çıkış
hb services add <makine> <servis> -- <komut>...          # ekle (--cwd <dizin>, --restart always|on-failure, --disabled)
hb services edit <makine> <servis> --command "<komut>"   # komutu, --cwd veya --restart değerini değiştir
hb services start|stop|restart <makine> <servis>
hb services logs <makine> <servis> [--tail <bayt>]       # son çıktı (stdout + stderr, servis başına son 256 KiB)
hb services rm <makine> <servis> [--yes]                 # durdur ve sil (onay ister)
```

```sh
hb services add web opencode -- opencode serve --hostname 0.0.0.0 --port 4096
hb ports expose web 4096                                  # servise dışarıdan eriş
```

- Servis makineyi uyanık tutmaz: makine otomatik duraklarsa servisler de durur, uyanınca devam eder. Sürekli çalışması
  gereken servisler için makinenin otomatik duraklatmasını kapat.
- Komut makine kullanıcısıyla `bash -lc` ile çalışır. Komuta secret yazma; `/workspace` içindeki bir dosyadan oku.
- Makine başına servis sayısı paketine bağlıdır (`PLAN_LIMIT_SERVICES`, çıkış 5). Eski imajlı makinelerde
  `SERVICES_UNSUPPORTED` (6) döner; makineyi yeniden oluştur.

## Claude Code girişi (`hb connect claude`)

Claude Code'a bir kez giriş yap; özel makinelerinde `claude` giriş istemeden açılır. Panelde de aynı bağlantı var:
https://hadronbox.tr/panel/entegrasyonlar/claude-code

```sh
hb connect claude            # adresi yazar, claude.ai'de onayla, gösterilen kodu (# dahil) yapıştır
hb connections [--json]      # bağlantıların: durum, hesap e-postası, son yenileme
hb disconnect claude [--yes] # bağlantıyı keser
```

- Kod 10 dakika geçerlidir ve ekrana yazılmaz. Etkileşimsiz çalışırken `hb connect claude` yalnız adresi yazar
  (`--json`: `{ authorizeUrl, expiresAt }`); kodu sonra `hb connect claude --code-stdin < kod.txt` ile ver.
- Yalnız senin özel makinelerin alır. Kuruluşta başka üye ya da bekleyen davet varsa hiçbir makine almaz (üyeler
  birbirinin makinesinde komut çalıştırabildiği için); ajan çalıştırmaları ve API anahtarıyla açılan makineler de almaz.
- Bu kuruluşta `machines:exec` yetkili bir API anahtarı makinedeki token'ı okuyabilir.
- Makinede `/logout` yaparsan o makine çıkar; yeniden açmak için `~/.claude/.hadronbox-optout` dosyasını sil.
- Bağlantıyı kesince dosya çalışan makinelerden kaldırılır; makineye verilmiş token en çok ~8 saat geçerli kalır.
- Anahtar kapsamı: `connect` / `disconnect` için `connections:write`, `connections` için `account:read`.

## Ayarlar (`hb config`)

```bash
hb config get                      # tüm ayarlar ve kaynakları
hb config get apiUrl               # yalnız değer (betikler için)
hb config set apiUrl https://api.hadronbox.tr
hb config set lang en              # mesaj dili: tr | en
hb config set profile dev          # etkin profil
hb config set apiUrl http://127.0.0.1:3000 --profile dev
hb config unset lang               # varsayılana dön
```

| Ayar      | Kapsam | Geçerli değer                                                      | Öncelik (yüksekten düşüğe)                                       |
| --------- | ------ | ------------------------------------------------------------------ | ---------------------------------------------------------------- |
| `apiUrl`  | profil | `https://…` (`http://` yalnız localhost); kimlik, sorgu, parça yok | `HADRONBOX_API_URL` > `config.json` > `https://api.hadronbox.tr` |
| `lang`    | profil | `tr`, `en`                                                         | `--lang` > `HADRONBOX_LANG` > `config.json` > `tr`               |
| `profile` | genel  | profil adı (`[a-z0-9][a-z0-9_-]{0,31}`)                            | `--profile` > `HADRONBOX_PROFILE` > `config.json` > `default`    |

- `get` komutun şu an kullanacağı değeri yazar; `--json` `{ key, value, source, stored }` verir (`source`: `flag`, `env`,
  `profile`, `default`). `apiUrl` ve `lang` için `--profile` ile başka bir profil seçilir.
- `set` değeri önce doğrular (geçersizse çıkış 2, dosya değişmez), sonra `config.json`'a **atomik** ve **0600** izinle
  yazar (geçici dosya, fsync, rename). Başkasına ait dizin/dosya veya sembolik bağ reddedilir (`INSECURE_PATH`);
  bozuk dosya `CONFIG_INVALID` (çıkış 1) verir ve değiştirilmez. `apiUrl` yazımı adres sapıtmasını önleyen
  `credentialOrigin` bağını **değiştirmez**: adres başka bir origin'e çevrilirse kayıtlı anahtar o adrese gönderilmez
  (uyarı verilir, anahtarı yeniden kaydetmek için `hb login`).
- `unset` ayarı dosyadan siler. API anahtarı bu komutla okunamaz veya yazılamaz (`hb login`, `hb logout`).
- İlgili ortam değişkeni tanımlıysa `set` uyarı verir: o çalıştırmada değişken önce gelir.
- `lang` ayarı komut mesajlarına uygulanır; `--lang` veya `HADRONBOX_LANG` verilmişse onlar kazanır. Config okunamıyorsa
  (bozuk dosya) bu ayar sessizce atlanır, hatayı ayarı kullanan komut bildirir.

## Ortam değişkenleri

| Değişken                     | Anlamı                                                                              |
| ---------------------------- | ----------------------------------------------------------------------------------- |
| `HADRONBOX_API_KEY`          | API anahtarı, kayıtlı girişten önce gelir                                           |
| `HADRONBOX_API_URL`          | API adresi (varsayılan `https://api.hadronbox.tr`). `http://` yalnız localhost için |
| `HADRONBOX_LANG`             | `tr` (varsayılan) veya `en`. `--lang` bayrağı bunu ezer                             |
| `HADRONBOX_PROFILE`          | Profil adı (varsayılan `default`). `--profile` bayrağı bunu ezer                    |
| `HADRONBOX_CONFIG_DIR`       | Yapılandırma dizini (mutlak yol)                                                    |
| `HADRONBOX_CREDENTIAL_STORE` | `auto` (varsayılan), `keychain` veya `file`                                         |
| `HADRONBOX_DEBUG=1`          | `--debug` ile aynı                                                                  |
| `NO_COLOR`, `CI`             | Renkleri kapatır                                                                    |

Kurumsal proxy: Node.js 20/22'deki yerleşik `fetch`, `HTTPS_PROXY` değişkenini kendiliğinden kullanmaz. Proxy
arkasındaysan Node.js 24+ ile `NODE_USE_ENV_PROXY=1` tanımla. Aksi halde bağlantı hatası (çıkış 7) alırsın.

## Dosyalar

| Platform     | Dizin                                                               |
| ------------ | ------------------------------------------------------------------- |
| Linux, macOS | `$XDG_CONFIG_HOME/hadronbox`, tanımlı değilse `~/.config/hadronbox` |
| Windows      | `%APPDATA%\hadronbox`                                               |

- `config.json`: gizli olmayan ayarlar: `{ "version": 1, "activeProfile": "…", "profiles": { "<ad>": { "apiUrl", "lang", "credentialOrigin" } } }`.
  `hb config` ile düzenlenir; `credentialOrigin` yalnız `hb login` tarafından yazılır.
  Kimlik bilgisi bu dosyada durmaz.
- `credentials.json`: yalnız anahtar zinciri kullanılamadığında yazılır. Dizin `0700`, dosya `0600` olur. Dosya
  atomik olarak yazılır (geçici dosya, fsync, rename, dizin fsync). İki CLI süreci aynı anda yazarsa son yazan
  kazanır.
- Güven kontrolleri (Linux, macOS; ssh `StrictModes` benzeri):
  - Dizin ve dosyalar çalışan kullanıcıya ait olmalıdır. Başka kullanıcıya aitse kullanılmaz (`kod: INSECURE_PATH`,
    çıkış 1).
  - Dosyalar sembolik bağla açılmaz (`O_NOFOLLOW`). Dizinin kendisi sembolik bağ olabilir (dotfiles kurulumları için).
  - Başkalarınca yazılabilen bir dizin `0700`'e çekilir. Başkalarınca okunabilen `credentials.json` ya da başkalarınca
    yazılabilen `config.json` `0600`'e çekilir. Her ikisinde de uyarı verilir.
  - Windows'ta bu kontroller yapılmaz; kullanıcı profilinin ACL'i geçerlidir.

Anahtar zinciri:

- **macOS:** Anahtar Zinciri'ne mutlak yol `/usr/bin/security` ile erişilir. Yazma işlemi `security -i` ile stdin
  üzerinden yapılır, anahtar argv'ye girmez. Not: `security` ile oluşturulan öğenin erişim listesi `security`
  aracını güvenilir sayar. Bu yüzden aynı kullanıcıyla çalışan bir süreç anahtarı sorusuz okuyabilir. Koruma düzeyi
  0600 dosyaya yakındır; farkı, anahtarın diskte düz metin olarak durmamasıdır.
- **Linux:** `secret-tool` (libsecret: GNOME Keyring, KWallet). Araç `$PATH` üzerinden aranmaz, yalnız sabit sistem
  dizinlerinde aranır: `/usr/bin`, `/bin`, `/usr/local/bin`, `/run/current-system/sw/bin`. Araç yoksa ya da D-Bus
  oturumu yoksa (sunucu, konteyner) dosyaya geçilir.
- **Windows:** dosya kullanılır.
- Her yazma işleminden sonra değer geri okunarak doğrulanır.

## Çıktı sözleşmesi

- Veri stdout'a yazılır. İlerleme, uyarı ve hata satırları stderr'e yazılır.
- `--json` verildiğinde stdout'ta her durumda yalnız tek bir JSON belgesi olur. Hatalar, Ctrl+C (`INTERRUPTED`),
  beklenmeyen iç hata (`INTERNAL`) ve eski Node.js (`UNSUPPORTED_NODE`) da buna dahildir:
  `{ "error": { "code": "PLAN_LIMIT_MACHINES", "message": "…", "details": { … } }, "exitCode": 5 }`.
  Sonuç yazıldıktan sonra bir hata oluşursa ikinci belge yazılmaz; hata stderr'e insan biçiminde gider.
  `--json` bayrağının değeri hatalı olsa bile (`--json=1`) hata JSON olarak yazılır.
- İnsan modunda bir hata stderr'de iki satır olarak görünür:

  ```
  hata: Makine sınırına ulaştın. Kullanmadığın bir makineyi silip tekrar dene.
  kod: PLAN_LIMIT_MACHINES
  ```

  `kod` değeri dilden bağımsızdır ve değişmez. Panel API'nin kodları olduğu gibi aktarılır.
  CLI'ın kendi kodları `src/errors/messages.ts` dosyasındadır. İkisi aynı ad uzayındadır. API kaynaklı bir hatada
  `details.apiCode` ve `details.httpStatus` her zaman ayrıca bulunur, kaynağı ayırt etmek için bunlara bak.

- Sunucudan ya da komut satırından gelip mesaja yazılan metinlerdeki kontrol karakterleri (C0, C1, bidi) silinir.

## Çıkış kodları

| Kod | Ad                 | Ne zaman                                                                                                                                                       |
| --- | ------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 0   | OK                 | Başarılı                                                                                                                                                       |
| 1   | GENERAL            | Genel hata: sunucu hatası (500), beklenmeyen yanıt, yönlendirme, bozuk ya da güvensiz yerel dosya, eski Node.js, iç hata                                       |
| 2   | USAGE              | Kullanım hatası: bilinmeyen komut veya seçenek, eksik ya da geçersiz argüman, geçersiz ortam değişkeni, API 400 `VALIDATION`, TTY yokken onay gerektiren işlem |
| 3   | AUTH               | Giriş yok (`AUTH_REQUIRED`), API anahtarı geçersiz, 401 veya 403 (`SESSION_REQUIRED`, `EMAIL_NOT_VERIFIED`, `FORBIDDEN_ROLE` …)                                |
| 4   | NOT_FOUND          | 404 / 410, `*_NOT_FOUND`                                                                                                                                       |
| 5   | PLAN_LIMIT         | 402, `PLAN_LIMIT_*`, `PLAN_UPGRADE_REQUIRED`                                                                                                                   |
| 6   | INVALID_STATE      | 409, `INVALID_STATE`, `NAME_TAKEN`                                                                                                                             |
| 7   | NETWORK            | Bağlantı hatası, zaman aşımı, 408, 429 (`RATE_LIMITED`), 502/503/504 (`SERVICE_UNAVAILABLE`)                                                                   |
| 8   | CLI_UPGRADE        | 426 / `CLI_UPGRADE_REQUIRED`: bu CLI sürümü artık desteklenmiyor (`npx hadronbox@latest`)                                                                      |
| 125 | REMOTE_NOT_STARTED | `exec` / `sh`: CLI tarafında hata (uzak komut başlamadan, bağlantı koptu, `--timeout`; aşağıya bak)                                                            |
| 130 | INTERRUPTED        | Ctrl+C / SIGINT                                                                                                                                                |

Eşleme kuralı: önce API kodu belirleyicidir (`PLAN_LIMIT_*` her zaman 5 döner), API kodu yoksa HTTP durumu
kullanılır. Bu değerler herkese açık bir sözleşmedir. Mevcut kodların numarası hiçbir zaman değiştirilmez
ve yeniden kullanılmaz. Yeni kodlar 9 ile 124 arasından seçilir.

### Uzak komut çıkış kodları (`exec`, `sh`)

Kurallar `exec` ve `sh` için geçerlidir (`sh` için `--json` yok; ayrıntılar yalnız `exec --json` çıktısında).

- Uzak komut bitince CLI onun çıkış kodunu (0–255) olduğu gibi döndürür. Süreç bir sinyalle ölürse
  `128 + sinyal numarası` döner (örneğin SIGKILL için 137).
- CLI tarafındaki her hata **125** ile çıkar, böylece hiçbir zaman uzak bir kodla karışmaz. Hata kodu ve mesajı
  değişmez. `--json` çıktısındaki `error.details` alanları:
  - `cliExitCode`: hatanın normal tablodaki sınıfı (ör. kota için 5);
  - `remoteStarted`: uzak komut başlamış mıydı;
  - `reason`: `not_started` (makine bulunamadı, kota, giriş yok, ağ…), `session_lost` (komut başladıktan sonra
    çıktı akışı koptu) ya da `timeout` (`exec --timeout` aşıldı; `code: TIMEOUT`).
- Ctrl+C 130 döner. 0.3.0 ile `hb exec` çıkmadan önce makinedeki komutu da durdurur (en çok birkaç saniye bekler;
  ikinci Ctrl+C hemen çıkar). Daha eski CLI ya da API'de komut makinede sürebilir (`--timeout` ile süre sınırı koy).
- Otomasyon için `--json` kullan. Bir CLI hatası her zaman `"error"` alanı olan tek bir belge üretir. `exec --json`
  başarıda `{ "executionId", "exitCode", "stdout", "stderr" }` belgesini yazar (komut bitince, akış olarak değil).
- Uygulama: `remoteExitCode()` (`src/errors/exit-codes.ts`), `toRemoteSetupError()` (`src/errors/cli-error.ts`).
  Bir komut bu davranışı `CommandSpec.passthroughExit: true` ile alır ve uzak süreç çalışmaya başladığında
  `ctx.markRemoteStarted()` çağırır.

## Lisans

Apache License 2.0 (`LICENSE`), telif hakkı Kuark Dijital. Bu lisans yalnız bu CLI için geçerlidir; hadronbox sunucu
tarafı kapalı kaynaktır.

## Geliştirme

Node.js 20 veya üstü:

```sh
npm ci
npm run typecheck                # tsc --noEmit
npm test                         # vitest
npm run build                    # dist/cli.js (sürüm ön kontrolü) + dist/hadronbox.js (CLI), esbuild, ESM
node dist/cli.js --help
npm run check:pack               # npm pack --dry-run: pakette yalnız beklenen dosyalar var mı
```

Bu depo hadronbox ana deposundan her sürümde aktarılır. Bu yüzden pull request kabul edilmez; hata ve öneriler için
issue aç. Güvenlik açıklarını issue yerine `SECURITY.md`'deki yoldan bildir. Sürümler `v*` etiketiyle, GitHub
Actions'tan npm Trusted Publishing ve provenance ile yayımlanır (`.github/workflows/npm-publish.yml`).

`npm pack` ve `npm publish` öncesinde `prepack` derlemeyi kendiliğinden çalıştırır.

Yeni bir komut eklemek için `src/commands/` altında bir `CommandSpec` yaz ve `src/commands/index.ts` dosyasındaki
`COMMANDS` listesine ekle. Komut, `ctx.services.api()` (kimliği doğrulanmış istemci), `ctx.services.config()`,
`ctx.services.credentials()` ve `ctx.out` (stdout/stderr ile `--json` sözleşmesi) üzerinden çalışır. Bir hata
bildirmek için `cliError('KOD', params)` fırlatırsın. Kullanıcı girdisini API yoluna koyarken her zaman
`` apiPath`/sandboxes/${ad}` `` kullan: her parçayı kodlar, `.` ve `..` değerlerini reddeder.
