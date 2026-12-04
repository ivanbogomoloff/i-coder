/**
 * Lightweight client-side personal-data / secret masker (RegEx + Set).
 * Organizational measure only — not a guarantee of full PII removal.
 *
 * Маскирование временно отключено: оно осложняет агентский кодинг на слабых моделях.
 * Вызовы maskData / maskMessageContents / maskEnvFileContent в чате и контексте закомментированы.
 * Сами функции оставлены, чтобы вернуть маскирование без переписывания модуля.
 */

export type MaskedDataKind =
  | 'email'
  | 'phone'
  | 'passport'
  | 'inn'
  | 'kpp'
  | 'account'
  | 'snils'
  | 'card'
  | 'credentials'
  | 'name'
  | 'ssh_key'
  | 'stopword';

/** Compiled once at module load. */
const REGEXES = {
  phone: /(?:\+?7|8)[\s(-]*\d{3}[\s)-]*\d{3}[\s-]*\d{2}[\s-]*\d{2}/g,
  credentials:
    /(db_password|api_key|password|пароль|secret|token)\s*[:=]\s*([^\s,;]+)/gi,
  email: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g,
  /** Series + number with a space (avoids clash with 10-digit INN). */
  ruPassport: /\b\d{4}\s\d{6}\b/g,
  inn: /\b\d{10}\b|\b\d{12}\b/g,
  kpp: /\b\d{9}\b/g,
  bankAccount: /\b\d{20}\b/g,
  snils: /\b\d{3}-\d{3}-\d{3}[\s-]?\d{2}\b/g,
  card: /\b(?:\d{4}[\s-]?){3}\d{4}\b/g,
  nameInitials: /[А-ЯЁ][а-яё]+\s[А-ЯЁ]\.[А-ЯЁ]\./g,
  /** Full PEM block when END present; else BEGIN line alone. */
  sshKeyBlock:
    /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----[\s\S]*?-----END (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/g,
  sshKeyHeader: /-----BEGIN (?:RSA |OPENSSH |EC |DSA )?PRIVATE KEY-----/g,
} as const;

const STOP_WORDS = new Set(['секрет', 'пароль', 'password']);

export type DataScan = {
  found: boolean;
  kinds: MaskedDataKind[];
};

export type MaskResult = {
  text: string;
  redacted: boolean;
  kinds: MaskedDataKind[];
};

/** Keep visual phone structure; mask digits after the leading +7/8 digit. */
function maskPhone(phoneStr: string): string {
  let digitCount = 0;
  return phoneStr.replace(/\d/g, (match) => {
    digitCount += 1;
    return digitCount > 1 ? '*' : match;
  });
}

function resetLastIndex(re: RegExp): void {
  re.lastIndex = 0;
}

/** Reserved / documentation emails (RFC 2606 example.*, RFC 6761 special-use TLDs, mDNS .local). */
export function isFixtureEmail(addr: string): boolean {
  const at = addr.lastIndexOf('@');
  if (at < 0 || at === addr.length - 1) return false;
  const domain = addr.slice(at + 1).toLowerCase();
  if (domain.startsWith('example.') || domain === 'example') return true;
  for (const suf of ['.test', '.invalid', '.localhost', '.local', '.example'] as const) {
    if (domain === suf.slice(1) || domain.endsWith(suf)) return true;
  }
  return domain === 'localhost';
}

function hasPersonalEmail(text: string): boolean {
  resetLastIndex(REGEXES.email);
  const matches = text.match(REGEXES.email);
  if (!matches) return false;
  return matches.some((m) => !isFixtureEmail(m));
}

function collectKinds(text: string): Set<MaskedDataKind> {
  const kinds = new Set<MaskedDataKind>();

  if (hasPersonalEmail(text)) kinds.add('email');

  const checks: { kind: MaskedDataKind; re: RegExp }[] = [
    { kind: 'phone', re: REGEXES.phone },
    { kind: 'credentials', re: REGEXES.credentials },
    { kind: 'passport', re: REGEXES.ruPassport },
    { kind: 'inn', re: REGEXES.inn },
    { kind: 'kpp', re: REGEXES.kpp },
    { kind: 'account', re: REGEXES.bankAccount },
    { kind: 'snils', re: REGEXES.snils },
    { kind: 'card', re: REGEXES.card },
    { kind: 'name', re: REGEXES.nameInitials },
    { kind: 'ssh_key', re: REGEXES.sshKeyHeader },
  ];

  for (const { kind, re } of checks) {
    resetLastIndex(re);
    if (re.test(text)) kinds.add(kind);
  }

  const lower = text.toLowerCase();
  for (const w of STOP_WORDS) {
    if (lower.includes(w)) {
      kinds.add('stopword');
      break;
    }
  }

  return kinds;
}

const PROXY_LINE_REGEXES = [
  REGEXES.phone,
  REGEXES.ruPassport,
  REGEXES.nameInitials,
  REGEXES.sshKeyHeader,
] as const;

function lineHasProxyPersonalData(line: string): boolean {
  resetLastIndex(REGEXES.email);
  const emails = line.match(REGEXES.email);
  if (emails?.some((addr) => !isFixtureEmail(addr))) return true;
  for (const re of PROXY_LINE_REGEXES) {
    resetLastIndex(re);
    if (re.test(line)) return true;
  }
  return false;
}

/**
 * First 1-based line that the proxy would reject: email (not a fixture),
 * phone, passport, name with initials, or a private-key header.
 * Stop-words and long digit ids are ignored.
 */
export function firstProxyPersonalDataLine(text: string): number | null {
  if (!text) return null;
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (lineHasProxyPersonalData(lines[i] ?? '')) return i + 1;
  }
  return null;
}

/** Detect likely personal data / secrets (heuristic). */
export function scanData(text: string): DataScan {
  if (!text) return { found: false, kinds: [] };
  const kinds = collectKinds(text);
  return { found: kinds.size > 0, kinds: [...kinds] };
}

/**
 * Mask sensitive patterns before sending text to an LLM.
 * Order: phone → credentials → hard entities → ssh PEM → stopword flag.
 */
export function maskData(text: string): MaskResult {
  if (!text) return { text, redacted: false, kinds: [] };

  const kinds = new Set<MaskedDataKind>();
  let masked = text;

  resetLastIndex(REGEXES.phone);
  masked = masked.replace(REGEXES.phone, (match) => {
    kinds.add('phone');
    return maskPhone(match);
  });

  resetLastIndex(REGEXES.credentials);
  masked = masked.replace(REGEXES.credentials, (_match, key: string, value: string) => {
    kinds.add('credentials');
    return `${key}=${'*'.repeat(value.length)}`;
  });

  // Prefer full PEM block; leftover BEGIN lines (no END) still masked.
  resetLastIndex(REGEXES.sshKeyBlock);
  masked = masked.replace(REGEXES.sshKeyBlock, () => {
    kinds.add('ssh_key');
    return '[SSH_KEY_HIDDEN]';
  });
  resetLastIndex(REGEXES.sshKeyHeader);
  masked = masked.replace(REGEXES.sshKeyHeader, () => {
    kinds.add('ssh_key');
    return '[SSH_KEY_HIDDEN]';
  });

  resetLastIndex(REGEXES.email);
  masked = masked.replace(REGEXES.email, (match) => {
    if (isFixtureEmail(match)) return match;
    kinds.add('email');
    return '[EMAIL_HIDDEN]';
  });

  const hard: { kind: MaskedDataKind; re: RegExp; placeholder: string }[] = [
    { kind: 'inn', re: REGEXES.inn, placeholder: '[INN_HIDDEN]' },
    { kind: 'passport', re: REGEXES.ruPassport, placeholder: '[PASSPORT_HIDDEN]' },
    { kind: 'kpp', re: REGEXES.kpp, placeholder: '[KPP_HIDDEN]' },
    { kind: 'account', re: REGEXES.bankAccount, placeholder: '[ACCOUNT_HIDDEN]' },
    { kind: 'snils', re: REGEXES.snils, placeholder: '[SNILS_HIDDEN]' },
    { kind: 'card', re: REGEXES.card, placeholder: '[CARD_HIDDEN]' },
    { kind: 'name', re: REGEXES.nameInitials, placeholder: '[NAME_HIDDEN]' },
  ];

  for (const { kind, re, placeholder } of hard) {
    resetLastIndex(re);
    masked = masked.replace(re, () => {
      kinds.add(kind);
      return placeholder;
    });
  }

  const lower = text.toLowerCase();
  for (const w of STOP_WORDS) {
    if (lower.includes(w)) {
      kinds.add('stopword');
      break;
    }
  }

  return {
    text: masked,
    redacted: kinds.size > 0 && masked !== text,
    kinds: [...kinds],
  };
}

/**
 * Mask string contents of chat messages before sending to an LLM.
 * Pass only non-system messages; system prompt stays outside this list.
 */
export function maskMessageContents<T extends { content: unknown }>(messages: T[]): T[] {
  return messages.map((m) => {
    if (typeof m.content !== 'string') return m;
    return { ...m, content: maskData(m.content).text };
  });
}
