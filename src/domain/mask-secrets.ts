const MASK = "[secret removed]";
const PRIVATE_KEY_BEGIN = /-----BEGIN [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;
const PRIVATE_KEY_END = /-----END [A-Z0-9 ]{0,40}PRIVATE KEY(?: BLOCK)?-----/g;

const TOKEN_FORMATS = new RegExp(
  [
    "gh[pousr]_[A-Za-z0-9]{20,255}",
    "github_pat_[A-Za-z0-9_]{20,255}",
    "sk-[A-Za-z0-9_-]{16,255}",
    "(?:AKIA|ASIA)[A-Z0-9]{16}",
    "xox[abeoprs]-[A-Za-z0-9-]{10,255}",
    "xapp-[A-Za-z0-9-]{10,255}",
    "AT(?:ATT|CTT|BB)[A-Za-z0-9_=-]{16,400}",
    "lin_(?:api|oauth)_[A-Za-z0-9]{16,255}",
    "npm_[A-Za-z0-9]{30,255}",
    "glpat-[A-Za-z0-9_-]{16,255}",
    "AIza[A-Za-z0-9_-]{30,60}",
    "eyJ[A-Za-z0-9_-]{8,4096}\\.[A-Za-z0-9_-]{8,8192}\\.[A-Za-z0-9_-]{8,4096}",
  ]
    .map((format) => `(?<![A-Za-z0-9_-])${format}`)
    .join("|"),
  "g",
);
const AUTHORIZATION = /\b(Bearer|Basic) +[A-Za-z0-9._~+/=-]{8,8192}/gi;
const URL_PASSWORD = /(:\/\/[^\s/:@]{0,128}:)[^\s/@]{1,512}(?=@)/g;
// The name is bounded and anchored, so a long run of word characters cannot be rescanned.
const NAMED_VALUE =
  /(?<![A-Za-z0-9_-])((?=[A-Za-z0-9_-]{0,80}(?:TOKEN|SECRET|PASSWORD|PASSWD|KEY))[A-Za-z][A-Za-z0-9_-]{0,80}["']?[ \t]{0,8}[=:][ \t]{0,8})("[^"\n]{1,8192}"|'[^'\n]{1,8192}'|[^\s"',;]{1,8192})/gi;
const PLAIN_VALUE = /^["']?(?:true|false|null|undefined|\d{1,6}|\$\{?\w{1,80}\}?)["']?$/i;

function maskPrivateKeys(text: string): string {
  let masked = "";
  let from = 0;
  PRIVATE_KEY_BEGIN.lastIndex = 0;
  for (;;) {
    const begin = PRIVATE_KEY_BEGIN.exec(text);
    if (!begin) return masked + text.slice(from);
    masked += text.slice(from, begin.index) + MASK;
    PRIVATE_KEY_END.lastIndex = PRIVATE_KEY_BEGIN.lastIndex;
    // Output can stop in the middle of a key, so a block with no end hides the rest.
    if (!PRIVATE_KEY_END.exec(text)) return masked;
    from = PRIVATE_KEY_END.lastIndex;
    PRIVATE_KEY_BEGIN.lastIndex = from;
  }
}

/** Replaces known secret formats. It cannot recognise every secret, and it never changes line count except inside a private key. */
export function maskSecrets(text: string): string {
  return maskPrivateKeys(text)
    .replace(TOKEN_FORMATS, MASK)
    .replace(AUTHORIZATION, `$1 ${MASK}`)
    .replace(URL_PASSWORD, `$1${MASK}`)
    .replace(NAMED_VALUE, (whole, name: string, value: string) =>
      PLAIN_VALUE.test(value) || value.startsWith("[secret") ? whole : name + MASK,
    );
}
