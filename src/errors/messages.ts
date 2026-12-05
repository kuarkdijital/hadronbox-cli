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
  // Command scan (hb exec). Fallback when the API's details are missing; COMMAND_BLOCKED_* below use them.
  COMMAND_BLOCKED: {
    tr: 'Güvenlik taraması komutu çalıştırmadı; komut başlamadı. Komutun bir parçası engelli bir ağ adresi ya da yol gibi göründü.',
    en: 'The security scan blocked the command; it did not start. A part of it looks like a blocked network address or path.',
  },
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
