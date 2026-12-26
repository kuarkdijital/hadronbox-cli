import type { Localized } from '../i18n';
import { ExitCode, type ExitCodeValue } from './exit-codes';

export interface CliErrorSpec extends Localized {
  readonly exit: ExitCodeValue;
}

/**
 * Errors raised by the CLI itself. The key is the stable machine-readable code printed as `kod: <CODE>` and in
 * `--json` as `error.code`; never rename one. Turkish copy uses the "sen" form (product voice).
 */
export const CLI_ERRORS = {
  UNKNOWN_COMMAND: {
    exit: ExitCode.USAGE,
    tr: 'Bilinmeyen komut: {command}.{suggestion} Komutlar için: hb --help',
    en: 'Unknown command: {command}.{suggestion} See: hb --help',
  },
  MISSING_COMMAND: {
    exit: ExitCode.USAGE,
    tr: '"{command}" bir alt komut bekliyor. Alt komutlar için: hb {command} --help',
    en: '"{command}" needs a subcommand. See: hb {command} --help',
  },
  UNKNOWN_OPTION: {
    exit: ExitCode.USAGE,
    tr: 'Bilinmeyen seçenek: {option}.',
    en: 'Unknown option: {option}.',
  },
  MISSING_OPTION_VALUE: {
    exit: ExitCode.USAGE,
    tr: '{option} seçeneği bir değer bekliyor.',
    en: 'Option {option} needs a value.',
  },
  INVALID_OPTION_VALUE: {
    exit: ExitCode.USAGE,
    tr: '{option} için geçersiz değer: "{value}". Geçerli değerler: {allowed}.',
    en: 'Invalid value for {option}: "{value}". Allowed values: {allowed}.',
  },
  OPTION_TAKES_NO_VALUE: {
    exit: ExitCode.USAGE,
    tr: '{option} bir değer almaz.',
    en: '{option} does not take a value.',
  },
  INVALID_PATH_SEGMENT: {
    exit: ExitCode.USAGE,
    tr: 'Geçersiz ad: "{value}".',
    en: 'Invalid name: "{value}".',
  },
  MISSING_ARGUMENT: {
    exit: ExitCode.USAGE,
    tr: 'Eksik argüman: {name}.',
    en: 'Missing argument: {name}.',
  },
  UNEXPECTED_ARGUMENT: {
    exit: ExitCode.USAGE,
    tr: 'Beklenmeyen argüman: "{argument}".',
    en: 'Unexpected argument: "{argument}".',
  },
  API_KEY_IN_ARGV: {
    exit: ExitCode.USAGE,
    tr: 'API anahtarını komut satırında verme: kabuk geçmişine ve süreç listesine sızar. HADRONBOX_API_KEY ortam değişkenini kullan.',
    en: 'Do not pass the API key on the command line: it leaks into shell history and the process list. Use the HADRONBOX_API_KEY environment variable.',
  },
  MISSING_API_KEY: {
    exit: ExitCode.USAGE,
    tr: 'API anahtarı verilmedi. Anahtarı stdin ile ver (hb login --with-api-key < anahtar.txt) veya HADRONBOX_API_KEY tanımla. Anahtar oluştur: https://hadronbox.tr/panel/api-anahtarlari',
    en: 'No API key given. Pipe it on stdin (hb login --with-api-key < key.txt) or set HADRONBOX_API_KEY. Create a key: https://hadronbox.tr/panel/api-anahtarlari',
  },
  BUDGET_NOT_SET: {
    exit: ExitCode.NOT_FOUND,
    tr: 'Bu hedef için bütçe yok: {target}. Bütçeleri gör: hb credits budget ls',
    en: 'There is no budget for this target: {target}. See the budgets: hb credits budget ls',
  },
  CONFIRMATION_REQUIRED: {
    exit: ExitCode.USAGE,
    tr: 'Bu işlem onay gerektiriyor; etkileşimsiz çalışırken --yes ekle.',
    en: 'This action needs confirmation; add --yes when running non-interactively.',
  },
  // hb connect claude: the pasted value is not `<code>#<state>` (checked before it is sent).
  CLAUDE_CODE_MALFORMED: {
    exit: ExitCode.USAGE,
    tr: 'Kod beklenen biçimde değil. claude.ai’nin gösterdiği kodun tamamını, # işareti dahil yapıştır.',
    en: 'The code is not in the expected form. Paste the whole code claude.ai shows, including the # sign.',
  },
  CONFLICTING_OPTIONS: {
    exit: ExitCode.USAGE,
    tr: '{first} ve {second} birlikte kullanılamaz.',
    en: '{first} and {second} cannot be used together.',
  },
  INVALID_MACHINE_NAME: {
    exit: ExitCode.USAGE,
    tr: 'Makine adı geçersiz: "{name}". Küçük harf, rakam ve "-" kullan; harf veya rakamla başlasın (2–40 karakter).',
    en: 'Invalid machine name: "{name}". Use lowercase letters, digits and "-", starting with a letter or digit (2–40 characters).',
  },
  INVALID_DISK_NAME: {
    exit: ExitCode.USAGE,
    tr: 'Disk adı geçersiz: "{name}". Küçük harf, rakam ve "-" kullan; harf veya rakamla başlasın (2–40 karakter).',
    en: 'Invalid disk name: "{name}". Use lowercase letters, digits and "-", starting with a letter or digit (2–40 characters).',
  },
  AMBIGUOUS_MACHINE: {
    exit: ExitCode.USAGE,
    tr: '"{name}" adında birden çok makine var; kimlikle belirt: {ids}',
    en: 'More than one machine is named "{name}"; use its id: {ids}',
  },
  MACHINE_NOT_FOUND: {
    exit: ExitCode.NOT_FOUND,
    tr: 'Makine bulunamadı: {name}',
    en: 'Machine not found: {name}',
  },
  SCHEDULE_JOB_NOT_FOUND: {
    exit: ExitCode.NOT_FOUND,
    tr: 'Zamanlanmış iş bulunamadı: {name}. Liste: hb schedules ls <makine>',
    en: 'Scheduled job not found: {name}. List: hb schedules ls <machine>',
  },
  SNAPSHOT_NOT_FOUND_BY_REF: {
    exit: ExitCode.NOT_FOUND,
    tr: 'Snapshot bulunamadı: {name}. Listelemek için: hb snapshots ls',
    en: 'Snapshot not found: {name}. List them: hb snapshots ls',
  },
  SNAPSHOT_FAILED: {
    exit: ExitCode.INVALID_STATE,
    tr: 'Snapshot alınamadı: {name} ({reason}). Biraz sonra yeniden dene.',
    en: 'The snapshot failed: {name} ({reason}). Try again shortly.',
  },
  SNAPSHOT_WAIT_TIMEOUT: {
    exit: ExitCode.NETWORK,
    tr: 'Snapshot {minutes} dakikada hazır olmadı: {name}. Arka planda sürüyor; durumu görmek için: hb snapshots ls',
    en: 'The snapshot was not ready after {minutes} minutes: {name}. It keeps running; check: hb snapshots ls',
  },
  RUN_TASK_TOO_LONG: {
    exit: ExitCode.USAGE,
    tr: 'Görev {limit} karakteri aşıyor ({size} karakter). Kısalt ya da adımlara böl.',
    en: 'The task exceeds {limit} characters ({size} characters). Shorten it or split it into steps.',
  },
  RUN_TASK_FILE_UNREADABLE: {
    exit: ExitCode.USAGE,
    tr: 'Görev dosyası okunamadı: {path} ({reason})',
    en: 'Could not read the task file: {path} ({reason})',
  },
  RUN_ID_INVALID: {
    exit: ExitCode.USAGE,
    tr: 'Çalıştırma kimliği geçersiz: "{value}". Biçim: run_ ve 32 onaltılık karakter; listelemek için: hb runs ls',
    en: 'Invalid run id: "{value}". Format: run_ followed by 32 hex characters; list them: hb runs ls',
  },
  GROUP_ID_INVALID: {
    exit: ExitCode.USAGE,
    tr: 'Karşılaştırma kimliği geçersiz: "{value}". Biçim: rgrp_ ve 32 onaltılık karakter; kimlik, hb run --agents çıktısındadır',
    en: 'Invalid comparison id: "{value}". Format: rgrp_ followed by 32 hex characters; the id is printed by hb run --agents',
  },
  AGENTS_INVALID: {
    exit: ExitCode.USAGE,
    tr: '--agents 2 ile 4 farklı ajan ister (virgülle ayır): {value}. Geçerli ajanlar: {allowed}',
    en: '--agents needs 2 to 4 different agents (comma separated): {value}. Valid agents: {allowed}',
  },
  FANOUT_PARTIAL: {
    exit: ExitCode.INVALID_STATE,
    tr: '{requested} makineden {created} tanesi açıldı; açılamayanlar: {failed}',
    en: '{created} of {requested} machines were opened; not opened: {failed}',
  },
  AGENT_RUN_FAILED: {
    exit: ExitCode.INVALID_STATE,
    tr: 'Ajan çalıştırması başarısız oldu: {id} ({reason}). Ayrıntı: hb runs show {id}',
    en: 'The agent run failed: {id} ({reason}). Details: hb runs show {id}',
  },
  AGENT_RUN_TIMED_OUT: {
    exit: ExitCode.INVALID_STATE,
    tr: 'Ajan çalıştırması süre sınırında bitmedi: {id}. Ayrıntı: hb runs show {id}',
    en: 'The agent run did not finish within its time limit: {id}. Details: hb runs show {id}',
  },
  AGENT_RUN_CANCELLED: {
    exit: ExitCode.INVALID_STATE,
    tr: 'Ajan çalıştırması iptal edildi: {id}',
    en: 'The agent run was cancelled: {id}',
  },
  AGENT_RUN_FOLLOW_TIMEOUT: {
    exit: ExitCode.NETWORK,
    tr: 'Çalıştırma {minutes} dakikada bitmedi: {id}. Sunucuda sürüyor; durumu görmek için: hb runs show {id}',
    en: 'The run did not end within {minutes} minutes: {id}. It keeps running; check: hb runs show {id}',
  },
  INVALID_ENV_VALUE: {
    exit: ExitCode.USAGE,
    tr: '{name} ortam değişkeni geçersiz: "{value}". Geçerli değerler: {allowed}.',
    en: 'Invalid {name} environment variable: "{value}". Allowed values: {allowed}.',
  },
  INVALID_API_URL: {
    exit: ExitCode.USAGE,
    tr: 'API adresi geçersiz: "{url}". https:// ile başlamalı (http:// yalnız localhost için).',
    en: 'Invalid API URL: "{url}". It must start with https:// (http:// only for localhost).',
  },
  INVALID_PROFILE: {
    exit: ExitCode.USAGE,
    tr: 'Profil adı geçersiz: "{profile}". Küçük harf, rakam, "-" ve "_" kullan (en çok 32 karakter).',
    en: 'Invalid profile name: "{profile}". Use lowercase letters, digits, "-" and "_" (max 32 characters).',
  },
  UNKNOWN_CONFIG_KEY: {
    exit: ExitCode.USAGE,
    tr: 'Bilinmeyen ayar: "{key}". Geçerli ayarlar: {allowed}.',
    en: 'Unknown setting: "{key}". Valid settings: {allowed}.',
  },
  INVALID_CONFIG_VALUE: {
    exit: ExitCode.USAGE,
    tr: '{key} ayarı için geçersiz değer: "{value}". Geçerli değerler: {allowed}.',
    en: 'Invalid value for setting {key}: "{value}". Allowed values: {allowed}.',
  },
  AUTH_REQUIRED: {
    exit: ExitCode.AUTH,
    tr: 'Giriş yapılmamış. HADRONBOX_API_KEY ortam değişkenini tanımla veya "hb login" çalıştır.',
    en: 'Not logged in. Set the HADRONBOX_API_KEY environment variable or run "hb login".',
  },
  CREDENTIAL_ORIGIN_MISMATCH: {
    exit: ExitCode.AUTH,
    tr: 'Kayıtlı anahtar {saved} için doğrulandı; {current} adresine gönderilmedi. O adres için "hb login" çalıştır ya da HADRONBOX_API_URL / profil adresini düzelt.',
    en: 'The stored key was verified for {saved}; it was not sent to {current}. Run "hb login" for that address or fix HADRONBOX_API_URL / the profile address.',
  },
  INVALID_API_KEY: {
    exit: ExitCode.AUTH,
    tr: 'API anahtarı geçersiz veya süresi dolmuş.',
    en: 'The API key is invalid or has expired.',
  },
  CONFIG_INVALID: {
    exit: ExitCode.GENERAL,
    tr: 'Yapılandırma dosyası okunamadı: {path}. Dosyayı düzelt veya sil.',
    en: 'Could not read the config file: {path}. Fix or delete it.',
  },
  INSECURE_PATH: {
    exit: ExitCode.GENERAL,
    tr: '{path} güvenli değil (başka kullanıcıya ait, sembolik bağ veya başkalarınca yazılabilir); kullanılmadı. Sahipliğini ve izinlerini düzelt (dizin 0700, dosya 0600).',
    en: '{path} is not safe (owned by another user, a symlink or writable by others); not used. Fix its owner and permissions (directory 0700, file 0600).',
  },
  CREDENTIAL_STORE_ERROR: {
    exit: ExitCode.GENERAL,
    tr: 'Kimlik bilgisi deposuna erişilemedi ({store}).',
    en: 'Could not access the credential store ({store}).',
  },
  NETWORK_ERROR: {
    exit: ExitCode.NETWORK,
    tr: 'Sunucuya bağlanılamadı ({host}). Ağ bağlantını kontrol et.',
    en: 'Could not connect to the server ({host}). Check your network connection.',
  },
  TIMEOUT: {
    exit: ExitCode.NETWORK,
    tr: 'İstek zaman aşımına uğradı ({seconds} sn).',
    en: 'The request timed out ({seconds} s).',
  },
  RATE_LIMITED: {
    exit: ExitCode.NETWORK,
    tr: 'Çok fazla istek gönderildi. {retryAfter} sn sonra tekrar dene.',
    en: 'Too many requests. Try again in {retryAfter} s.',
  },
  SERVICE_UNAVAILABLE: {
    exit: ExitCode.NETWORK,
    tr: 'Hizmet şu an kullanılamıyor. Biraz sonra tekrar dene.',
    en: 'The service is temporarily unavailable. Try again shortly.',
  },
  // 503 SANDBOX_HOST_UNAVAILABLE — the machine's host cannot be reached; retryable.
  SANDBOX_HOST_UNAVAILABLE: {
    exit: ExitCode.NETWORK,
    tr: 'Makinenin sunucusu şu an yanıt vermiyor. {retryAfter} sn sonra tekrar dene.',
    en: 'The machine’s host is not responding right now. Try again in {retryAfter} s.',
  },
  // 503 HOST_CAPACITY_EXHAUSTED — no host has room for the machine right now; retryable.
  HOST_CAPACITY_EXHAUSTED: {
    exit: ExitCode.NETWORK,
    tr: 'Şu an bu makine için boş kapasite yok. {retryAfter} sn sonra tekrar dene.',
    en: 'There is no free capacity for this machine right now. Try again in {retryAfter} s.',
  },
  // 503 SNAPSHOTS_UNAVAILABLE — POST /snapshots while the snapshot pipeline is off; not fixed by waiting.
  SNAPSHOTS_UNAVAILABLE: {
    exit: ExitCode.GENERAL,
    tr: 'Snapshot alma bu ortamda şu an kapalı. Biraz sonra tekrar dene.',
    en: 'Taking snapshots is turned off in this environment right now. Try again later.',
  },
  // 503 MACHINE_IMAGE_UNAVAILABLE — the chosen image is not available on this deployment; not fixed by waiting.
  MACHINE_IMAGE_UNAVAILABLE: {
    exit: ExitCode.GENERAL,
    tr: 'Seçilen makine imajı bu ortamda henüz kullanılamıyor. Başka bir imaj seç.',
    en: 'The selected machine image is not available in this environment yet. Pick another image.',
  },
  // exec: the output stream ended or broke after the command had started.
  EXEC_STREAM_LOST: {
    exit: ExitCode.NETWORK,
    tr: 'Komut çıktısı beklenmedik biçimde kesildi; komut makinede çalışmaya devam etmiş olabilir.',
    en: 'The command output stream was cut off unexpectedly; the command may still be running in the machine.',
  },
  // sh: stdin must be a terminal (raw mode, keystrokes).
  SH_REQUIRES_TTY: {
    exit: ExitCode.USAGE,
    tr: 'hb sh etkileşimli bir terminal ister; stdin bir terminal değil. Tek bir komut çalıştırmak için: hb exec <ad> -- <komut>',
    en: 'hb sh needs an interactive terminal; stdin is not a terminal. To run a single command: hb exec <name> -- <command>',
  },
  // cp: file copy between this computer and a machine.
  CP_NEEDS_ONE_REMOTE: {
    exit: ExitCode.USAGE,
    tr: 'hb cp tam olarak bir makine yolu ister (<makine>:<yol>): hb cp ./dosya web:dizin/ ya da hb cp web:dosya ./',
    en: 'hb cp needs exactly one machine path (<machine>:<path>): hb cp ./file web:dir/ or hb cp web:file ./',
  },
  CP_REMOTE_PATH_OUTSIDE_WORKSPACE: {
    exit: ExitCode.USAGE,
    tr: 'Makine yolu /workspace içinde olmalı: {path}. Göreli yaz (web:proje/a.txt) ya da /workspace/ ile başlat.',
    en: 'The machine path must be inside /workspace: {path}. Write it relative (web:project/a.txt) or start it with /workspace/.',
  },
  CP_IS_DIRECTORY: {
    exit: ExitCode.USAGE,
    tr: '{path} bir dizin; dizin kopyalamak için -r kullan.',
    en: '{path} is a directory; use -r to copy a directory.',
  },
  CP_NOT_A_DIRECTORY: {
    exit: ExitCode.USAGE,
    tr: '-r bir dizin bekliyor: {path}',
    en: '-r expects a directory: {path}',
  },
  CP_LOCAL_NOT_FOUND: {
    exit: ExitCode.NOT_FOUND,
    tr: 'Yerel dosya ya da dizin bulunamadı: {path}',
    en: 'Local file or directory not found: {path}',
  },
  CP_LOCAL_WRITE_FAILED: {
    exit: ExitCode.GENERAL,
    tr: 'Yerel hedefe yazılamadı: {path} ({reason})',
    en: 'Could not write the local target: {path} ({reason})',
  },
  CP_FILE_TOO_LARGE: {
    exit: ExitCode.USAGE,
    tr: 'Dosya {limit} MB sınırını aşıyor ({size} MB). Daha büyük dosyalar için makinede git, curl ya da paket yöneticisi kullan.',
    en: 'The file exceeds the {limit} MB limit ({size} MB). For larger files use git, curl or a package manager in the machine.',
  },
  CP_ARCHIVE_TOO_LARGE: {
    exit: ExitCode.USAGE,
    tr: 'Dizin sıkıştırılmış hâliyle {limit} MB sınırını aşıyor. Daha küçük parçalar halinde kopyala ya da makinede git kullan.',
    en: 'The compressed directory exceeds the {limit} MB limit. Copy it in smaller parts or use git in the machine.',
  },
  CP_MACHINE_NOT_RUNNING: {
    exit: ExitCode.INVALID_STATE,
    tr: '{name} makinesi çalışmıyor (durum: {status}). Önce devam ettir: hb resume {name}',
    en: 'Machine {name} is not running (status: {status}). Resume it first: hb resume {name}',
  },
  CP_TAR_UNAVAILABLE: {
    exit: ExitCode.GENERAL,
    tr: 'Dizin kopyalamak (-r) için bilgisayarında tar komutu gerekir; bulunamadı.',
    en: 'Copying a directory (-r) needs the tar command on this computer; it was not found.',
  },
  CP_TAR_FAILED: {
    exit: ExitCode.GENERAL,
    tr: 'tar başarısız oldu ({side}): {detail}',
    en: 'tar failed ({side}): {detail}',
  },
  // sh: no built-in WebSocket (Node 20 without --experimental-websocket).
  SH_WEBSOCKET_UNAVAILABLE: {
    exit: ExitCode.GENERAL,
    tr: 'hb sh için Node.js 22 veya üstü gerekir (yerleşik WebSocket; şu an {current}). Diğer komutlar bu sürümle çalışır.',
    en: 'hb sh needs Node.js 22 or newer (built-in WebSocket; current {current}). The other commands work with this version.',
  },
  TERMINAL_BAD_WS_URL: {
    exit: ExitCode.GENERAL,
    tr: 'Sunucu geçersiz bir terminal adresi döndürdü; bağlantı kurulmadı.',
    en: 'The server returned an invalid terminal address; no connection was made.',
  },
  TERMINAL_CONNECTION_LOST: {
    exit: ExitCode.NETWORK,
    tr: 'Terminal bağlantısı koptu ve iki dakika içinde yeniden kurulamadı. Makinede çalışan komutlar sonlanmış olabilir; tekrar bağlanmak için hb sh komutunu yeniden çalıştır.',
    en: 'The terminal connection dropped and could not be restored within two minutes. Commands running in the machine may have ended; run hb sh again to reconnect.',
  },
  TERMINAL_SESSION_ENDED: {
    exit: ExitCode.GENERAL,
    tr: 'Terminal oturumu sona erdi (panelden ya da başka bir yerden kapatıldı veya süresi doldu).',
    en: 'The terminal session ended (closed from the panel or elsewhere, or it expired).',
  },
  TERMINAL_MAX_DURATION: {
    exit: ExitCode.GENERAL,
    tr: 'Terminal oturumu azami süreye ulaştı ve kapatıldı. Yeni oturum için hb sh komutunu tekrar çalıştır.',
    en: 'The terminal session reached its maximum duration and was closed. Run hb sh again for a new session.',
  },
  TERMINAL_TAKEN_OVER: {
    exit: ExitCode.GENERAL,
    tr: 'Bu terminal oturumuna başka bir yerden bağlanıldı; bu bağlantı kapatıldı.',
    en: 'This terminal session was taken over from somewhere else; this connection was closed.',
  },
  TERMINAL_CONNECTION_LIMIT: {
    exit: ExitCode.NETWORK,
    tr: 'Terminal bağlantı sınırına ulaşıldı. Biraz bekleyip tekrar dene.',
    en: 'The terminal connection limit was reached. Wait a little and try again.',
  },
  TERMINAL_UNAUTHORIZED: {
    exit: ExitCode.AUTH,
    tr: 'Terminal bağlantı izni doğrulanamadı. Tekrar dene; sorun sürerse API anahtarının machines:exec kapsamı olduğundan emin ol.',
    en: 'The terminal connection could not be authorized. Try again; if it persists make sure the API key has the machines:exec scope.',
  },
  TERMINAL_CLOSED: {
    exit: ExitCode.GENERAL,
    tr: 'Terminal bağlantısı beklenmedik biçimde kapandı (kod {code}).',
    en: 'The terminal connection closed unexpectedly (code {code}).',
  },
  // SSH (hb ssh-proxy / hb ssh / hb ssh-config / hb ssh-keys).
  SSH_PROXY_NEEDS_PIPE: {
    exit: ExitCode.USAGE,
    tr: 'hb ssh-proxy, ssh’ın ProxyCommand’i olarak çalışır; elle bağlanmak için: hb ssh <ad>',
    en: 'hb ssh-proxy runs as ssh’s ProxyCommand; to connect by hand use: hb ssh <name>',
  },
  SSH_WEBSOCKET_UNAVAILABLE: {
    exit: ExitCode.GENERAL,
    tr: 'SSH bağlantısı için Node.js 22 veya üstü gerekir (yerleşik WebSocket; şu an {current}).',
    en: 'SSH connections need Node.js 22 or newer (built-in WebSocket; current {current}).',
  },
  SSH_HOST_KEY_UNKNOWN: {
    exit: ExitCode.GENERAL,
    tr: 'Bu makinenin host anahtarı kayıtlı değil ({file}); bağlanılmadı. Önce: hb ssh-config --machine {machine}',
    en: 'No host key is pinned for this machine ({file}); not connecting. First run: hb ssh-config --machine {machine}',
  },
  SSH_HOST_KEY_MISMATCH: {
    exit: ExitCode.GENERAL,
    tr: 'Makinenin host anahtarı kayıtlı olanla uyuşmuyor; bağlanılmadı. Kaydı API’den yenilemek için: hb ssh-config --machine {machine}',
    en: 'The machine host key does not match the pinned one; not connecting. To refresh the entry from the API: hb ssh-config --machine {machine}',
  },
  SSH_BAD_WS_URL: {
    exit: ExitCode.GENERAL,
    tr: 'Sunucu geçersiz bir SSH bağlantı adresi döndürdü; bağlanılmadı.',
    en: 'The server returned an invalid SSH connection address; not connecting.',
  },
  SSH_UNAUTHORIZED: {
    exit: ExitCode.AUTH,
    tr: 'SSH bağlantı izni doğrulanamadı (bilet geçersiz ya da erişim kaldırıldı).',
    en: 'The SSH connection could not be authorized (invalid ticket or access revoked).',
  },
  SSH_MAX_DURATION: {
    exit: ExitCode.NETWORK,
    tr: 'SSH bağlantısı 3 saatlik süre sınırına ulaştı; yeniden bağlanınca yeni bağlantı açılır.',
    en: 'The SSH connection reached its 3-hour limit; reconnecting opens a new one.',
  },
  SSH_MACHINE_PAUSED: {
    exit: ExitCode.INVALID_STATE,
    tr: 'Makine duraklatıldığı ya da durdurulduğu için SSH bağlantısı kapandı.',
    en: 'The SSH connection closed because the machine was paused or stopped.',
  },
  SSH_IDLE: {
    exit: ExitCode.NETWORK,
    tr: 'SSH bağlantısı uzun süre veri akmadığı için kapandı.',
    en: 'The SSH connection closed after a long time without traffic.',
  },
  SSH_CONNECTION_LIMIT: {
    exit: ExitCode.NETWORK,
    tr: 'SSH bağlantı sınırına ulaşıldı (makine başına en çok 8 açık bağlantı). Birini kapatıp yeniden dene.',
    en: 'The SSH connection limit was reached (at most 8 open connections per machine). Close one and try again.',
  },
  SSH_NOT_SUPPORTED: {
    exit: ExitCode.INVALID_STATE,
    tr: 'Makine SSH bağlantısını kabul etmedi: henüz hazır değil ya da SSH desteği olmayan eski bir imajla açılmış. Bir süre sonra yeniden dene; sürerse makineyi yeniden oluştur.',
    en: 'The machine refused the SSH connection: it is not ready yet or was created from an older image without SSH. Try again shortly; if it persists, create the machine again.',
  },
  SSH_CONNECTION_LOST: {
    exit: ExitCode.NETWORK,
    tr: 'SSH bağlantısı koptu (kod {code}).',
    en: 'The SSH connection dropped (code {code}).',
  },
  SSH_CLIENT_NOT_FOUND: {
    exit: ExitCode.GENERAL,
    tr: 'ssh komutu bulunamadı. OpenSSH istemcisini kur (Windows: Ayarlar → Sistem → İsteğe bağlı özellikler → OpenSSH İstemcisi).',
    en: 'The ssh command was not found. Install the OpenSSH client (Windows: Settings → System → Optional features → OpenSSH Client).',
  },
  SSH_SELF_PATH_UNKNOWN: {
    exit: ExitCode.GENERAL,
    tr: 'CLI’ın kendi yolu belirlenemedi; ProxyCommand yazılamadı. hb’yi npm ile kurup (npm i -g hadronbox) tekrar dene.',
    en: 'The CLI could not determine its own path, so no ProxyCommand can be written. Install hb with npm (npm i -g hadronbox) and try again.',
  },
  SSH_PATH_UNSUPPORTED: {
    exit: ExitCode.GENERAL,
    tr: 'Bu yol ssh yapılandırmasına güvenle yazılamıyor (tırnak ya da satır sonu içeriyor): {path}',
    en: 'This path cannot be written safely into an ssh config (it contains a quote or a line break): {path}',
  },
  SSH_INVALID_SERVER_VALUE: {
    exit: ExitCode.GENERAL,
    tr: 'Sunucudan gelen değer ({field}) ssh yapılandırmasına güvenle yazılamıyor; dosyalar değiştirilmedi.',
    en: 'A value from the server ({field}) cannot be written safely into the ssh config; no file was changed.',
  },
  SSH_NO_MACHINES: {
    exit: ExitCode.NOT_FOUND,
    tr: 'SSH ile bağlanılabilecek makine yok (çalışan ya da duraklatılmış). Önce bir makine oluştur: hb create',
    en: 'There is no machine to connect to over SSH (running or paused). Create one first: hb create',
  },
  SSH_KEY_FILE_UNREADABLE: {
    exit: ExitCode.GENERAL,
    tr: 'Açık anahtar dosyası okunamadı: {path}',
    en: 'The public key file could not be read: {path}',
  },
  SSH_KEY_FILE_PRIVATE: {
    exit: ExitCode.USAGE,
    tr: 'Bu bir özel anahtar; gönderilmedi. Yalnız açık anahtar (.pub dosyası) eklenir.',
    en: 'This is a private key; it was not sent. Only a public key (the .pub file) can be added.',
  },
  SSH_KEY_FILE_INVALID: {
    exit: ExitCode.USAGE,
    tr: 'Tek satırlık bir OpenSSH açık anahtarı bekleniyordu (ör. ~/.ssh/id_ed25519.pub).',
    en: 'Expected a single-line OpenSSH public key (e.g. ~/.ssh/id_ed25519.pub).',
  },
  SSH_LOCAL_KEY_INVALID: {
    exit: ExitCode.GENERAL,
    tr: '{path} geçerli bir açık anahtar değil. Dosyayı (ve aynı adlı özel anahtarı) silip hb ssh-config komutunu yeniden çalıştır.',
    en: '{path} is not a valid public key. Delete it (and the private key of the same name) and run hb ssh-config again.',
  },
  SERVER_ERROR: {
    exit: ExitCode.GENERAL,
    tr: 'Sunucu hatası (HTTP {status}). Sorun sürerse destekle iletişime geç.',
    en: 'Server error (HTTP {status}). Contact support if it persists.',
  },
  UNEXPECTED_RESPONSE: {
    exit: ExitCode.GENERAL,
    tr: 'Sunucudan beklenmeyen yanıt (HTTP {status}).',
    en: 'Unexpected response from the server (HTTP {status}).',
  },
  RESPONSE_TOO_LARGE: {
    exit: ExitCode.GENERAL,
    tr: 'Sunucu yanıtı çok büyük (en çok {limit} MB).',
    en: 'The server response is too large (max {limit} MB).',
  },
  HTTP_ERROR: {
    exit: ExitCode.GENERAL,
    tr: 'İstek başarısız oldu (HTTP {status}).',
    en: 'The request failed (HTTP {status}).',
  },
  CLI_UPGRADE_REQUIRED: {
    exit: ExitCode.CLI_UPGRADE,
    tr: 'Bu CLI sürümü artık desteklenmiyor. Güncelle: npx hadronbox@latest',
    en: 'This CLI version is no longer supported. Update: npx hadronbox@latest',
  },
  UNSUPPORTED_NODE: {
    exit: ExitCode.GENERAL,
    tr: 'hadronbox Node.js {required} veya üstünü gerektirir (şu an {current}).',
    en: 'hadronbox requires Node.js {required} or newer (current {current}).',
  },
  INTERRUPTED: {
    exit: ExitCode.INTERRUPTED,
    tr: 'İptal edildi.',
    en: 'Interrupted.',
  },
  INTERNAL: {
    exit: ExitCode.GENERAL,
    tr: 'Beklenmeyen bir hata oluştu. Ayrıntı için --debug ile tekrar çalıştır.',
    en: 'An unexpected error occurred. Run again with --debug for details.',
  },
} as const satisfies Record<string, CliErrorSpec>;

export type CliErrorCode = keyof typeof CLI_ERRORS;

/**
 * CLI copy for panel API error codes. The exit code is derived from the code and the HTTP status
 * (api-error-map.ts), not stored here. Codes missing from this table fall back to the server message.
 */
export const API_ERROR_MESSAGES: Readonly<Record<string, Localized>> = {
  VALIDATION: { tr: 'İstek doğrulanamadı: {detail}', en: 'Request validation failed: {detail}' },
  INVALID_API_KEY: CLI_ERRORS.INVALID_API_KEY,
  // 401 without a usable credential: the CLI always sends its key, so the key was not recognised.
  UNAUTHENTICATED: CLI_ERRORS.INVALID_API_KEY,
  SESSION_REQUIRED: {
    tr: 'Bu işlem API anahtarıyla yapılamaz; hadronbox.tr panelinden yap.',
    en: 'This action is not available with an API key; use the hadronbox.tr panel.',
  },
  SESSION_INVALID: CLI_ERRORS.INVALID_API_KEY,
  TOKEN_INVALID: CLI_ERRORS.INVALID_API_KEY,
  EMAIL_NOT_VERIFIED: {
    tr: 'E-posta adresin doğrulanmamış. hadronbox.tr üzerinden doğruladıktan sonra tekrar dene.',
    en: 'Your email address is not verified. Verify it on hadronbox.tr and try again.',
  },
  ORG_REQUIRES_TWO_FACTOR: {
    tr: 'Bu organizasyon iki adımlı doğrulama gerektiriyor. hadronbox.tr/panel/hesap adresinden iki adımlı doğrulamayı aç.',
    en: 'This organization requires two-factor authentication. Turn it on at hadronbox.tr/panel/hesap.',
  },
  NOT_A_MEMBER: {
    tr: 'Bu organizasyonun üyesi değilsin.',
    en: 'You are not a member of this organization.',
  },
  FORBIDDEN_ROLE: {
    tr: 'Bu işlem için rolün yetmiyor.',
    en: 'Your role does not allow this action.',
  },
  PLAN_UPGRADE_REQUIRED: {
    tr: 'Bu özellik paketinde yok. Paketlerini panelden görebilirsin: https://hadronbox.tr/panel/faturalama',
    en: 'This feature is not in your package. See your package in the panel: https://hadronbox.tr/panel/faturalama',
  },
  PLAN_LIMIT_MACHINES: {
    tr: 'Makine sınırına ulaştın. Kullanmadığın bir makineyi silip tekrar dene.',
    en: 'You have reached your machine limit. Delete a machine you no longer use and try again.',
  },
  PLAN_LIMIT_SNAPSHOTS: {
    tr: 'Snapshot sınırına ulaştın. Eskilerini silip tekrar dene.',
    en: 'You have reached your snapshot limit. Delete old ones and try again.',
  },
  PLAN_LIMIT_STORAGE: {
    tr: 'Kalıcı disk (/workspace) sınırına ulaştın. Kullanmadığın bir diski ya da snapshot’ı silip tekrar dene.',
    en: 'You have reached your persistent disk (/workspace) limit. Delete a disk or snapshot you no longer use and try again.',
  },
  PLAN_LIMIT_API_KEYS: {
    tr: 'API anahtarı sınırına ulaştın. Kullanmadıklarını panelden sil.',
    en: 'You have reached the API key limit. Delete unused keys in the panel.',
  },
  PLAN_LIMIT_SECRETS: {
    tr: 'Secret sınırına ulaştın.',
    en: 'You have reached your secret limit.',
  },
  PLAN_LIMIT_WEBHOOKS: {
    tr: 'Webhook sınırına ulaştın.',
    en: 'You have reached your webhook limit.',
  },
  // size above plan maxVcpu / maxMemoryMib. PLAN_LIMIT_SIZE_DETAILED is used when the body has
  // `details` (size, maxVcpu, maxMemoryMib, allowedSizes); this is the fallback for a body without them.
  PLAN_LIMIT_SIZE: {
    tr: 'Seçtiğin makine boyutu paketinde açık değil. Daha küçük bir boyut seç (--size small veya --size medium).',
    en: 'The machine size you chose is not open on your package. Choose a smaller size (--size small or --size medium).',
  },
  SANDBOX_NOT_FOUND: { tr: 'Makine bulunamadı.', en: 'Machine not found.' },
  UNKNOWN_SANDBOX: { tr: 'Makine bulunamadı.', en: 'Machine not found.' },
  SNAPSHOT_NOT_FOUND: { tr: 'Snapshot bulunamadı.', en: 'Snapshot not found.' },
  SNAPSHOT_NOT_READY: { tr: 'Snapshot henüz hazır değil.', en: 'The snapshot is not ready yet.' },
  SANDBOX_NOT_SNAPSHOTTABLE: {
    tr: 'Bu makinenin şu an snapshot’ı alınamaz.',
    en: 'This machine cannot be snapshotted right now.',
  },
  TEMPLATE_NOT_FOUND: { tr: 'Şablon bulunamadı.', en: 'Template not found.' },
  INVALID_STATE: {
    tr: 'Makine bu işlem için uygun durumda değil.',
    en: 'The machine is not in a state that allows this action.',
  },
  NAME_TAKEN: { tr: 'Bu ad zaten kullanılıyor.', en: 'This name is already taken.' },
  RESERVED_NAME: { tr: 'Bu ad ayrılmış, başka bir ad seç.', en: 'This name is reserved; choose another.' },
  SANDBOX_HOST_BUSY: {
    tr: 'Makinenin sunucusunda şu an çok fazla komut çalışıyor. Birkaç saniye sonra tekrar dene.',
    en: 'Too many commands are running on the machine’s host. Try again in a few seconds.',
  },
  PLAN_CATALOG_MISSING: {
    tr: 'Paket bilgisi şu an okunamıyor. Biraz sonra tekrar dene.',
    en: 'Package information is unavailable right now. Try again shortly.',
  },
  ENCRYPTION_UNAVAILABLE: {
    tr: 'Ortam değişkenleri şu an şifrelenemiyor. Biraz sonra tekrar dene.',
    en: 'Environment variables cannot be encrypted right now. Try again shortly.',
  },
  RESERVED_ENV_KEY: {
    tr: 'Bu ortam değişkeni adı ayrılmış, kullanılamaz.',
    en: 'This environment variable name is reserved.',
  },
  CONFLICTING_SOURCE: {
    tr: '--template ve --snapshot birlikte verilemez.',
    en: '--template and --snapshot cannot be given together.',
  },
  ACCOUNT_SUSPENDED: { tr: 'Hesabın askıya alınmış.', en: 'This account is suspended.' },
  ACCOUNT_INACTIVE: { tr: 'Hesabın etkin değil.', en: 'This account is inactive.' },
  ACCOUNT_DELETION_PENDING: {
    tr: 'Hesabın silinmek üzere (30 günlük geri alma süresinde). Geri almak için hadronbox.tr panelini kullan.',
    en: 'Your account is scheduled for deletion (30-day undo window). Use the hadronbox.tr panel to undo it.',
  },
  MACHINE_OWNER_SUSPENDED: {
    tr: 'Makinenin sahibi askıya alındığı için makine devam ettirilemez.',
    en: 'The machine cannot be resumed because its owner is suspended.',
  },
  MACHINE_ABUSE_HOLD: {
    tr: 'Makine, açık bir kötüye kullanım incelemesi nedeniyle bekletiliyor. Destekle iletişime geç.',
    en: 'The machine is on hold because of an open abuse review. Contact support.',
  },
  ORGANIZATION_DELETION_PENDING: {
    tr: 'Organizasyon silinmek üzere; silinene kadar salt okunur.',
    en: 'The organization is scheduled for deletion and is read-only until then.',
  },
  INSUFFICIENT_SCOPE: {
    tr: 'Bu API anahtarının kapsamı bu işleme yetmiyor. Gereken kapsamla yeni bir anahtar oluştur: https://hadronbox.tr/panel/api-anahtarlari',
    en: 'This API key does not have the scope this action needs. Create a key with the required scope: https://hadronbox.tr/panel/api-anahtarlari',
  },
  NEW_ACCOUNT_LIMIT: {
    tr: 'Yeni hesaplar ilk günlerde daha sıkı bir sınırla çalışır. E-postanı doğrula ve biraz bekle ya da çalışan bir makineyi duraklat.',
    en: 'New accounts run with a stricter limit during their first days. Verify your email and wait, or pause a running machine.',
  },
  TERMINAL_SESSION_NOT_FOUND: {
    tr: 'Terminal oturumu bulunamadı ya da sona erdi.',
    en: 'Terminal session not found or already ended.',
  },
  PLAN_LIMIT_TERMINALS: {
    tr: 'Eşzamanlı terminal oturumu sınırına ulaştın. Açık bir oturumu (panel sekmesi ya da başka bir hb sh) kapatıp tekrar dene.',
    en: 'You reached the concurrent terminal session limit. Close an open session and try again.',
  },
  CREDIT_INSUFFICIENT: {
    tr: 'Bakiyen bu işlem için yetmiyor. Bakiyeni panelden gör: https://hadronbox.tr/panel/bakiye',
    en: 'Your credit balance is not enough for this action. See your balance in the panel: https://hadronbox.tr/panel/bakiye',
  },
  TERMINAL_LIMIT_MACHINE: {
    tr: 'Bu makinede en fazla 8 terminal oturumu açık olabilir. Birini kapatıp tekrar dene.',
    en: 'This machine already has the maximum of 8 terminal sessions. Close one and try again.',
  },
  PORT_NOT_FOUND: {
    tr: 'Önizleme portu bulunamadı ya da kaldırılmış.',
    en: 'Preview port not found or already removed.',
  },
  PORT_ALREADY_EXPOSED: {
    tr: 'Bu makinenin bu portu zaten açık. Mevcut önizleme adresini kullan: hb ports ls <makine>',
    en: 'This port of the machine is already exposed. Use its existing preview URL: hb ports ls <machine>',
  },
  PORT_ACCESS_LOCKED: {
    tr: 'Bu port makinedeki uygulamaya ait ya da kilitli: kaldırılamaz; kilitli port herkese açık yapılamaz. Adresi: hb ports ls <makine>',
    en: 'This port belongs to the app on the machine or is locked: it cannot be removed, and a locked port stays private. Its URL: hb ports ls <machine>',
  },
  PORT_RESERVED: {
    tr: 'Bu port platform tarafından ayrılmış (52, 5900-5999, 6080, 8052). Başka bir port seç.',
    en: 'This port is reserved by the platform (52, 5900-5999, 6080, 8052). Choose another port.',
  },
  PLAN_LIMIT_PORTS: {
    tr: 'Açık önizleme portu sınırına ulaştın. Kullanmadığın bir portu kapatıp tekrar dene: hb ports rm',
    en: 'You reached the open preview port limit. Remove a port you no longer use and try again: hb ports rm',
  },
  FEATURE_NOT_AVAILABLE: {
    tr: 'Bu özellik henüz kullanıma açık değil.',
    en: 'This feature is not available yet.',
  },
  EDGE_UNAVAILABLE: {
    tr: 'Terminal ve önizleme portları bu ortamda şu an kullanılamıyor. Daha sonra tekrar dene.',
    en: 'Terminals and preview ports are not available on this deployment right now. Try again later.',
  },
  // EDGE_UNAVAILABLE with details.feature = "ssh": EDGE_UNAVAILABLE_SSH below.
  PREVIEW_BLOCKED: {
    tr: 'Bu önizleme portu platform tarafından engellendi; erişim anahtarı verilemiyor.',
    en: 'This preview port is blocked by the platform; no access token can be issued.',
  },
  // Per-machine auto-pause settings.
  AUTO_PAUSE_REQUIRED: {
    tr: 'Paketinde otomatik duraklatma kapatılamaz. Boşta kalma süresini --idle-timeout ile kısaltabilirsin.',
    en: 'Your package does not allow turning auto-pause off. You can shorten the idle timeout with --idle-timeout.',
  },
  IDLE_TIMEOUT_OUT_OF_RANGE: {
    tr: 'Boşta kalma süresi paketinin izin verdiği aralığın dışında.',
    en: 'The idle timeout is outside the range your package allows.',
  },
  // Machine tools.
  TOOLS_WITH_SNAPSHOT: {
    tr: 'Anlık görüntüden açılan makinede araç seçilemez; araçlar anlık görüntüyle birlikte gelir. Araç seçimini kaldır.',
    en: 'Tools cannot be chosen for a machine created from a snapshot; the snapshot brings its own tools. Drop the tool selection.',
  },
  TOOLS_DISK_BUDGET: {
    tr: 'Seçilen araçlar makinenin araç diskine sığmıyor. Daha az araç seç.',
    en: 'The selected tools do not fit the machine tool disk. Choose fewer tools.',
  },
  TOOL_NOT_FOUND: {
    tr: 'Bu araç makinede yok.',
    en: 'This tool is not on the machine.',
  },
  TOOL_NOT_RETRYABLE: {
    tr: 'Bu aracın kurulumu yeniden denenemez: deneme hakkı bitti ya da araç artık katalogda değil.',
    en: 'This tool install cannot be retried: its attempts are used up or the tool is no longer in the catalogue.',
  },
  // Background services.
  PLAN_LIMIT_SERVICES: {
    tr: 'Bu makinenin servis sınırına ulaştın. Kullanmadığın bir servisi silip tekrar dene: hb services rm',
    en: 'You reached the service limit of this machine. Delete a service you no longer use and try again: hb services rm',
  },
  SERVICE_NOT_FOUND: {
    tr: 'Bu makinede bu adda bir servis yok. Servisleri gör: hb services ls <makine>',
    en: 'This machine has no service with this name. List its services: hb services ls <machine>',
  },
  SERVICE_NAME_TAKEN: {
    tr: 'Bu makinede bu adda bir servis zaten var. Başka bir ad seç ya da mevcut servisi değiştir: hb services edit',
    en: 'This machine already has a service with this name. Choose another name or change the existing one: hb services edit',
  },
  SERVICES_UNSUPPORTED: {
    tr: 'Bu makinenin imajı servisleri desteklemiyor. Makineyi yeni imajla yeniden oluştur.',
    en: 'This machine’s image does not support services. Re-create the machine with a new image.',
  },
  SERVICE_DISABLED: {
    tr: 'Servis durdurulmuş. Yeniden başlatmak yerine önce başlat: hb services start',
    en: 'The service is stopped. Start it instead of restarting it: hb services start',
  },
  WORKSPACE_SIZE_NOT_ALLOWED: {
    tr: 'Planın bu disk boyutuna izin vermiyor. Seçenekleri gör: hb disk',
    en: 'Your plan does not allow this disk size. See the choices: hb disk',
  },
  WORKSPACE_SHRINK_REFUSED: {
    tr: 'Kalıcı disk küçültülemez; yalnız büyütülebilir.',
    en: 'The persistent disk cannot be made smaller, only larger.',
  },
  WORKSPACE_GROW_UNAVAILABLE: {
    tr: 'Kalıcı disk şu an büyütülemiyor (sunucu güncelleniyor, yer yok ya da disk taşınıyor). Biraz sonra yeniden dene.',
    en: 'The persistent disk cannot grow right now (server update, no room, or the disk is being moved). Try again later.',
  },
  // Machine size.
  DESKTOP_SIZE_TOO_SMALL: {
    tr: 'Masaüstü makine en az medium boyutunda olmalı (2 GB bellek masaüstüne yetmez). --size medium ya da --size large ver.',
    en: 'A desktop machine needs at least the medium size (2 GB of memory is not enough for the desktop). Pass --size medium or --size large.',
  },
  // Spend budgets (hb credits budget).
  BUDGET_EXCEEDED: {
    tr: 'Bu ayki harcama bütçesi doldu (eylemi: duraklat). Başlatmak için bütçeyi artır (hb credits budget set --limit <TL>), --action warn yap ya da kaldır (hb credits budget rm).',
    en: 'This month’s spend budget is used up (action: pause). To start, raise it (hb credits budget set --limit <TL>), switch to --action warn or remove it (hb credits budget rm).',
  },
  BUDGET_NOT_FOUND: {
    tr: 'Bu bütçe bulunamadı; güncel liste: hb credits budget ls',
    en: 'This budget was not found; current list: hb credits budget ls',
  },
  BUDGET_EXISTS: {
    tr: 'Bu hedef için zaten bir bütçe var; hb credits budget set ile değiştir.',
    en: 'This target already has a budget; change it with hb credits budget set.',
  },
  // Scheduled jobs (hb schedules).
  SCHEDULE_NOT_FOUND: {
    tr: 'Bu zamanlanmış iş bulunamadı; güncel liste: hb schedules ls <makine>',
    en: 'This scheduled job was not found; current list: hb schedules ls <machine>',
  },
  SCHEDULE_LIMIT: {
    tr: 'Bir organizasyonda en fazla 5 zamanlanmış iş olabilir. Yenisini eklemek için birini sil: hb schedules rm <iş>',
    en: 'An organization can have at most 5 scheduled jobs. Delete one to add another: hb schedules rm <job>',
  },
  SCHEDULE_NEW_ORGANIZATION: {
    tr: 'Yeni organizasyonlarda zamanlanmış iş oluşturma ilk 7 gün kapalıdır (kötüye kullanımı önlemek için). Süre dolunca yeniden dene.',
    en: 'Creating scheduled jobs is closed during the first 7 days of a new organization (to prevent abuse). Try again after that.',
  },
  SCHEDULE_CRON_INVALID: {
    tr: 'Zamanlama ifadesi geçersiz. 5 alanlı cron kullan (dakika saat gün ay haftanın-günü, İstanbul saati); en kısa aralık komut işlerinde 15 dakika, ajan işlerinde 1 saattir.',
    en: 'The schedule expression is invalid. Use a 5-field cron (minute hour day month weekday, Istanbul time); the shortest interval is 15 minutes for command jobs and 1 hour for agent jobs.',
  },
  SCHEDULE_AGENT_DISABLED: {
    tr: 'Ajan çalıştırma özelliği bu platformda kapalı; zamanlanmış ajan işi oluşturulamaz ya da etkinleştirilemez.',
    en: 'The agent feature is turned off on this platform; a scheduled agent job cannot be created or enabled.',
  },
  SCHEDULE_DISABLED: {
    tr: 'Bu iş devre dışı. Etkinleştir: hb schedules enable <iş>',
    en: 'This job is disabled. Enable it: hb schedules enable <job>',
  },
  TRIGGER_UNAUTHORIZED: {
    tr: 'Tetik isteği yetkilendirilemedi: token ya da imza geçersiz.',
    en: 'The trigger request was not authorised: the token or signature is invalid.',
  },
  TRIGGER_PAYLOAD_TOO_LARGE: {
    tr: 'Tetik isteğinin gövdesi çok büyük.',
    en: 'The trigger request body is too large.',
  },
  // Agent runs (hb run, hb runs).
  AGENT_RUNS_DISABLED: {
    tr: 'Ajan çalıştırma şu an kapalı. Daha sonra tekrar dene.',
    en: 'Agent runs are turned off right now. Try again later.',
  },
  AGENT_RUN_NOT_FOUND: {
    tr: 'Bu çalıştırma bulunamadı; güncel liste: hb runs ls',
    en: 'This run was not found; current list: hb runs ls',
  },
  REPO_URL_INVALID: {
    tr: 'Repo adresi kabul edilmedi. Adres https:// ile başlamalı ve github.com, gitlab.com ya da bitbucket.org üzerinde olmalı; kullanıcı adı, parola, port ve sorgu içeremez. Özel repolar henüz desteklenmiyor.',
    en: 'The repository address was not accepted. It must start with https:// and be on github.com, gitlab.com or bitbucket.org, with no user name, password, port or query. Private repositories are not supported yet.',
  },
  AGENT_RUN_SECRET_NOT_FOUND: {
    tr: 'Verdiğin secret adlarından biri organizasyonunda yok. Adları panelde Secret’lar sayfasından kontrol et.',
    en: 'One of the secret names you gave does not exist in your organization. See the Secrets page in the panel.',
  },
  AGENT_RUN_NOT_CANCELLABLE: {
    tr: 'Bu çalıştırma zaten bitti; iptal edilemez. Durum: hb runs show <id>',
    en: 'This run has already ended and cannot be cancelled. Status: hb runs show <id>',
  },
  AGENT_RUN_GROUP_NOT_FOUND: {
    tr: 'Bu karşılaştırma bulunamadı; kimlik, hb run --agents çıktısındadır.',
    en: 'This comparison was not found; the id is printed by hb run --agents.',
  },
  AGENT_RUN_LIMIT: {
    tr: 'Aynı anda en fazla 5 bitmemiş çalıştırman olabilir. Biri bitince tekrar dene (hb runs ls) ya da birini iptal et (hb runs cancel <id>).',
    en: 'You can have at most 5 unfinished runs at a time. Try again when one ends (hb runs ls) or cancel one (hb runs cancel <id>).',
  },
  // Ö8 desktop automation (GET/POST /v1/sandboxes/:id/desktop/*; SDK / MCP callers, no hb command yet).
  DESKTOP_AUTOMATION_DISABLED: {
    tr: 'Masaüstü otomasyonu bu ortamda henüz açık değil.',
    en: 'Desktop automation is not enabled in this environment yet.',
  },
  DESKTOP_NOT_AVAILABLE: {
    tr: 'Masaüstü şu an kullanılamıyor: makine masaüstü şablonundan açılmamış, çalışmıyor ya da masaüstü henüz hazır değil. Makineyi başlat (hb start <ad>) ve birkaç saniye sonra tekrar dene.',
    en: 'The desktop is not available: the machine is not a desktop machine, is not running, or the desktop is not ready yet. Start it (hb start <name>) and try again in a few seconds.',
  },
  DESKTOP_AUTOMATION_UNSUPPORTED: {
    tr: 'Bu makine otomasyon araçları olmayan eski bir masaüstü imajından açılmış. Masaüstü otomasyonu için makineyi yeniden oluştur.',
    en: 'This machine was created from an older desktop image without automation tools. Recreate the machine to use desktop automation.',
  },
  // SSH keys and tickets (hb ssh-keys, hb ssh-config, hb ssh-proxy).
  SSH_KEY_INVALID: {
    tr: 'Bu açık anahtar kabul edilmedi. Tek satırlık bir OpenSSH açık anahtarı ver (ör. ~/.ssh/id_ed25519.pub); RSA anahtarı en az 3072 bit olmalı.',
    en: 'This public key was not accepted. Give a single-line OpenSSH public key (e.g. ~/.ssh/id_ed25519.pub); RSA keys need at least 3072 bits.',
  },
  SSH_KEY_DUPLICATE: {
    tr: 'Bu SSH anahtarını zaten eklemişsin.',
    en: 'You have already added this SSH key.',
  },
  SSH_KEY_IN_USE: {
    tr: 'Bu SSH anahtarı bu organizasyonda başka bir üyeye kayıtlı. Kendine ait ayrı bir anahtar kullan.',
    en: 'This SSH key is already registered to another member of this organization. Use a key of your own.',
  },
  SSH_KEY_LIMIT: {
    tr: 'En fazla 10 SSH anahtarı ekleyebilirsin. Kullanmadığın bir anahtarı silip yeniden dene.',
    en: 'You can add at most 10 SSH keys. Delete a key you no longer use and try again.',
  },
  SSH_KEY_NOT_FOUND: {
    tr: 'Bu SSH anahtarı bulunamadı.',
    en: 'This SSH key was not found.',
  },
  SSH_NO_KEYS: {
    tr: 'SSH ile bağlanmak için önce bir SSH anahtarı ekle (hb ssh-config).',
    en: 'Add an SSH key before connecting over SSH (hb ssh-config).',
  },
  SSH_NOT_READY: {
    tr: 'Makine SSH bağlantısına henüz hazır değil. Birkaç saniye sonra yeniden dene.',
    en: 'The machine is not ready for SSH yet. Try again in a few seconds.',
  },
  MACHINE_PAUSED_IDLE: {
    tr: 'Makine boşta kaldığı için az önce duraklatıldı; editörün yeniden bağlanması onu uyandırmaz. Editör penceresini yeniden yükle ya da hb ssh ile bağlan.',
    en: 'The machine was paused for inactivity a moment ago; an editor reconnect does not wake it. Reload the editor window or connect with hb ssh.',
  },
  // Claude Code sign-in (`hb connect claude`, `hb disconnect claude`).
  CLAUDE_CONNECTION_NOT_FOUND: {
    tr: 'Bağlı bir Claude Code girişin yok.',
    en: 'You have no connected Claude Code sign-in.',
  },
  CLAUDE_OAUTH_STATE_INVALID: {
    tr: 'Bu kod bekleyen bir Claude girişine ait değil ya da süresi doldu. hb connect claude ile yeniden başlat.',
    en: 'This code does not belong to a pending Claude sign-in, or it expired. Start again with hb connect claude.',
  },
  CLAUDE_OAUTH_CODE_INVALID: {
    tr: 'Anthropic bu kodu kabul etmedi. hb connect claude ile yeniden başlat ve yeni kodu yapıştır.',
    en: 'Anthropic did not accept this code. Start again with hb connect claude and paste the new code.',
  },
  CLAUDE_OAUTH_UNAVAILABLE: {
    tr: 'Claude girişi şu anda tamamlanamadı. Biraz sonra yeniden dene.',
    en: 'The Claude sign-in could not be completed right now. Try again shortly.',
  },
  // Named disks (ADR-diskler, /v1/disks; hb disk ls|show|create|grow|rename|rm, hb create --disk / --new-disk).
  DISKS_DISABLED: {
    tr: 'Adlandırılmış diskler bu ortamda henüz açık değil. Kalıcı diskini hb disk ile görebilir, hb disk grow <boyut> ile büyütebilirsin.',
    en: 'Named disks are not available in this environment yet. See your persistent disk with hb disk and grow it with hb disk grow <size>.',
  },
  DISK_NOT_FOUND: {
    tr: 'Bu disk bulunamadı. Disklerini gör: hb disk ls',
    en: 'This disk was not found. See your disks: hb disk ls',
  },
  DISK_NAME_TAKEN: {
    tr: 'Bu kuruluşta bu adda bir disk zaten var. Başka bir ad seç.',
    en: 'A disk with this name already exists in this organization. Choose another name.',
  },
  DISK_NOT_OWNER: {
    tr: 'Bu işlemi yalnız diskin sahibi yapabilir.',
    en: 'Only the owner of the disk can do this.',
  },
  PLAN_LIMIT_DISKS: {
    tr: 'Disk sınırına ulaştın. Kullanmadığın bir diski silip tekrar dene.',
    en: 'You have reached your disk limit. Delete a disk you no longer use and try again.',
  },
  PLAN_LIMIT_DISK_STORAGE: {
    tr: 'Disklerinin toplam boyutu paket sınırını aşıyor. Daha küçük bir boyut seç ya da kullanmadığın bir diski sil.',
    en: 'The total size of your disks would exceed your plan limit. Choose a smaller size or delete a disk you no longer use.',
  },
  // ADR-diskler D3: `diskId` / `newDisk` of a machine create.
  DISK_IN_USE: {
    tr: 'Bu disk bir makineye takılı. O makineyi sil ya da başka bir disk seç (hb disk ls).',
    en: 'This disk is attached to a machine. Delete that machine or choose another disk (hb disk ls).',
  },
  DISK_UNAVAILABLE: {
    tr: 'Bu disk şu an kullanılamıyor (kayıp ya da sunucular arasında taşınıyor). Biraz sonra yeniden dene.',
    en: 'This disk is not available right now (lost or moving between hosts). Try again later.',
  },
  DISK_OVER_PLAN: {
    tr: 'Bu disk paketinin izin verdiği en büyük boyuttan büyük. Paketini yükselt ya da başka bir disk seç.',
    en: 'This disk is larger than your plan allows. Upgrade your plan or choose another disk.',
  },
  DISK_WITH_SNAPSHOT: {
    tr: "Snapshot'tan açılan makineye disk seçilemez; makine snapshot'ın kendi diskiyle açılır.",
    en: 'A machine created from a snapshot cannot get a disk; it boots with the snapshot’s own disk.',
  },
  // ADR-diskler D4: DELETE /v1/disks/:id.
  DISK_CONFIRM_MISMATCH: {
    tr: 'Onay için diskin adını tam olarak yaz.',
    en: 'Type the exact name of the disk to confirm.',
  },
  // App templates (ADR-uygulama-sablonlari): `hb create --app`, the app status / logs / credentials.
  APP_TEMPLATE_NOT_FOUND: {
    tr: 'Bu uygulama şu an sunulmuyor. Uygulama listesine bak ve başka birini seç.',
    en: 'This app is not offered right now. Check the app list and choose another one.',
  },
  APP_BASE_MISMATCH: {
    tr: 'Seçilen şablon bu uygulamaya uymuyor. Şablonu belirtme; uygulama kendi şablonunu seçer.',
    en: 'The chosen template does not fit this app. Leave the template out; the app chooses its own.',
  },
  APP_SIZE_TOO_SMALL: {
    tr: 'Bu uygulama daha büyük bir makine istiyor. Daha büyük bir boyut seç.',
    en: 'This app needs a larger machine. Choose a larger size.',
  },
  APP_DISK_BUDGET: {
    tr: 'Bu uygulama makinenin diskine sığmıyor.',
    en: 'This app does not fit the machine disk.',
  },
  APP_NOT_FOUND: {
    tr: 'Bu makinede böyle bir uygulama yok.',
    en: 'This machine has no such app.',
  },
  APP_NOT_RETRYABLE: {
    tr: 'Uygulama kurulumu yeniden denenemez: kurulum başarısız değil ya da deneme hakkı bitti.',
    en: 'The app install cannot be retried: it has not failed, or its attempts are used up.',
  },
  APPS_UNSUPPORTED: {
    tr: 'Makine şu an uygulama isteklerini yanıtlayamıyor. Birkaç dakika sonra tekrar dene.',
    en: 'The machine cannot answer app requests right now. Try again in a few minutes.',
  },
  APP_CREDENTIALS_FORBIDDEN: {
    tr: 'Uygulamanın giriş bilgisini yalnız makinenin sahibi görebilir.',
    en: 'Only the owner of the machine can see the login details of the app.',
  },
  APP_CREDENTIALS_NOT_FOUND: {
    tr: 'Bu uygulamanın gösterilecek bir giriş bilgisi yok ya da kurulum onu henüz yazmadı.',
    en: 'This app has no login details to show, or the install has not written them yet.',
  },
  // Command scan (hb exec). Fallback when the API's details are missing; COMMAND_BLOCKED_* below use them.
  COMMAND_BLOCKED: {
    tr: 'Güvenlik taraması komutu çalıştırmadı; komut başlamadı. Komutun bir parçası engelli bir ağ adresi ya da yol gibi göründü.',
    en: 'The security scan blocked the command; it did not start. A part of it looks like a blocked network address or path.',
  },
};

/** 503 EDGE_UNAVAILABLE with `details.feature = "ssh"`: SSH access is switched off on this deployment. One line. */
export const EDGE_UNAVAILABLE_SSH: Localized = {
  tr: 'SSH erişimi şu an kapalı; daha sonra tekrar dene. Terminal için: hb sh <ad>',
  en: 'SSH access is switched off right now; try again later. For a terminal use: hb sh <name>',
};

/**
 * COMMAND_BLOCKED with `details { reason: loopback | not_allowlisted, target { text, host? } }`: the static scan may
 * have read a word (`12:00`, `8080:80`, `localhost:3000`) as an address. Second line: the way around it.
 */
export const COMMAND_BLOCKED_ADDRESS: Localized = {
  tr: 'Güvenlik taraması komutu çalıştırmadı: komut içindeki "{text}" bir ağ adresi{host} gibi göründüğü için engellendi; komut başlamadı.\nÇözüm: komutu "hb sh <makine>" ile etkileşimli terminalde çalıştır ya da bir betik dosyasına yaz, "hb cp betik.sh <makine>:betik.sh" ile gönder ve "hb exec <makine> -- sh betik.sh" ile çalıştır.',
  en: 'The security scan blocked the command: "{text}" in the command looks like a network address{host}; the command did not start.\nWay around: run it in an interactive terminal with "hb sh <machine>", or write it to a script file, send it with "hb cp script.sh <machine>:script.sh" and run "hb exec <machine> -- sh script.sh".',
};

/** COMMAND_BLOCKED for intentional blocks (metadata, internal network, host paths): the reason, no workaround. */
export const COMMAND_BLOCKED_POLICY: Localized = {
  tr: 'Güvenlik taraması komutu çalıştırmadı: komut içindeki "{text}" {what}; bu erişim her zaman engellidir. Komut başlamadı.',
  en: 'The security scan blocked the command: "{text}" in the command {what}, which is always blocked. The command did not start.',
};
export const COMMAND_BLOCKED_POLICY_REASONS: Readonly<Record<string, Localized>> = {
  metadata: { tr: 'bir bulut meta veri servisine erişiyor', en: 'reaches a cloud metadata service' },
  internal_network: { tr: 'bir iç ağ adresine erişiyor', en: 'reaches an internal network address' },
  metadata_path: {
    tr: 'sunucu meta verisine ya da bir kimlik bilgisi dizinine erişiyor',
    en: 'reaches host metadata or a credentials directory',
  },
  escape_path: {
    tr: 'makinenin dışına çıkan bir yol (Docker soketi, SSH anahtarı ya da sistem soketi)',
    en: 'is a path out of the machine (Docker socket, SSH key or system socket)',
  },
};

/**
 * Whole-request refusals of a fan-out or an agent comparison (`details { requested, remaining }`): the sentence names
 * what was asked and what fits. Keyed by the API code.
 */
export const CAPACITY_SHORT: Readonly<Record<string, Localized>> = {
  PLAN_LIMIT_MACHINES: {
    tr: '{requested} makine istendi ama aynı anda en fazla {limit} makine açılabilir ({used} makine kullanımda, {remaining} makine daha açılabilir). Sayıyı azalt; hb machines create için --partial sığan kadarını açar.',
    en: '{requested} machines were requested but at most {limit} machines can be open at the same time ({used} in use, {remaining} more can open). Ask for fewer; with hb machines create, --partial opens as many as fit.',
  },
  CREDIT_INSUFFICIENT: {
    tr: '{requested} makine istendi ama bakiyen en fazla {remaining} makineyi başlatmaya yetiyor. Bakiye yükle: hb credits',
    en: '{requested} machines were requested but your balance covers starting at most {remaining}. Top up: hb credits',
  },
  BUDGET_EXCEEDED: {
    tr: '{requested} makine istendi ama bu ayki harcama sınırı en fazla {remaining} makineye yetiyor. Sınırı gör: hb credits budget ls',
    en: '{requested} machines were requested but this month’s spend budget covers at most {remaining}. See the budgets: hb credits budget ls',
  },
};

/** IDLE_TIMEOUT_OUT_OF_RANGE with the API's `details { min, max, requested }`. */
export const IDLE_TIMEOUT_RANGE_DETAILED: Localized = {
  tr: 'Boşta kalma süresi {min}–{max} dakika arasında olmalı (istenen: {requested}).',
  en: 'The idle timeout must be between {min} and {max} minutes (requested: {requested}).',
};

/**
 * Limit errors with the uniform `details { resource, limit, used, planBased, paymentsEnabled }`.
 * While payments are off the copy never offers a purchase ("paketler açıldığında"); platform constants never mention plans.
 */
export const PLAN_LIMIT_DETAILED: Localized = {
  tr: '{label} sınırına ulaştın ({used}/{limit}).',
  en: 'You have reached the {label} limit ({used}/{limit}).',
};
export const PLAN_LIMIT_TAIL_SOON: Localized = {
  tr: 'Daha yüksek limitler ücretli paketler açıldığında gelecek.',
  en: 'Higher limits come when the paid packages open.',
};
export const PLAN_LIMIT_TAIL_UPGRADE: Localized = {
  tr: 'Daha fazlası için paketlerine bak: https://hadronbox.tr/panel/faturalama',
  en: 'See your packages for more: https://hadronbox.tr/panel/faturalama',
};
export const PLAN_LIMIT_LABELS: Readonly<Record<string, Localized>> = {
  machines: { tr: 'Makine', en: 'machine' },
  snapshots: { tr: 'Snapshot', en: 'snapshot' },
  members: { tr: 'Üye', en: 'member' },
  vcpuPerMachine: { tr: 'Makine başına vCPU', en: 'vCPU per machine' },
  memoryMibPerMachine: { tr: 'Makine başına bellek (MiB)', en: 'memory per machine (MiB)' },
  apiKeys: { tr: 'API anahtarı', en: 'API key' },
  secrets: { tr: 'Secret', en: 'secret' },
  webhooks: { tr: 'Webhook', en: 'webhook' },
  terminalSessions: { tr: 'Eşzamanlı terminal oturumu', en: 'concurrent terminal session' },
  exposedPorts: { tr: 'Açık önizleme portu', en: 'open preview port' },
  storageMib: { tr: 'Kalıcı disk (MiB)', en: 'persistent disk (MiB)' },
  servicesPerMachine: { tr: 'Makine başına servis', en: 'services per machine' },
};

/** PLAN_LIMIT_SIZE with the API's `details` (api-error-map.ts fills the placeholders). */
export const PLAN_LIMIT_SIZE_DETAILED: Localized = {
  tr: '"{size}" boyutu paketine dahil değil (makine başına en fazla {maxVcpu} vCPU / {maxMemoryGib} GiB RAM). İzin verilen boyutlar: {allowed}.',
  en: '"{size}" is not included in your package (at most {maxVcpu} vCPU / {maxMemoryGib} GiB RAM per machine). Allowed sizes: {allowed}.',
};

/** Generic copy for unknown future `PLAN_LIMIT_*` codes (e.g. ports, terminals) so they still read well. */
export const GENERIC_PLAN_LIMIT: Localized = {
  tr: 'Paketinin sınırına ulaştın. Ayrıntı için panelde “Paket ve limitler” sayfasına bak: https://hadronbox.tr/panel/faturalama',
  en: 'You have reached a limit of your package. See “Package and limits” in the panel: https://hadronbox.tr/panel/faturalama',
};
