import { tr } from '../i18n';

/** Allowed email domains for OTP login (must match backend whitelist). */
export const ALLOWED_EMAIL_DOMAINS = [
  'mail.ru',
  'bk.ru',
  'inbox.ru',
  'list.ru',
  'internet.ru',
  'xmail.ru',
  'yandex.ru',
  'ya.ru',
  'yandex.com',
  'rambler.ru',
  'lenta.ru',
  'ro.ru',
  'r0.ru',
  'myrambler.ru',
  'autorambler.ru',
  'gmail.com',
] as const;

export function invalidDomainMessage(): string {
  return tr('shell.login.invalidDomain');
}

const allowedSet = new Set<string>(ALLOWED_EMAIL_DOMAINS);

export function normalizeEmail(raw: string): string {
  return raw.trim().toLowerCase();
}

export function emailDomain(email: string): string {
  const at = email.lastIndexOf('@');
  if (at < 0 || at === email.length - 1) return '';
  return email.slice(at + 1);
}

export function isAllowedEmailDomain(email: string): boolean {
  const domain = emailDomain(normalizeEmail(email));
  return domain !== '' && allowedSet.has(domain);
}

export function looksLikeEmail(email: string): boolean {
  const n = normalizeEmail(email);
  const at = n.lastIndexOf('@');
  return at > 0 && at < n.length - 1 && !n.includes(' ');
}
