import { describe, expect, it } from 'vitest';
import { isFixtureEmail, maskData, maskMessageContents, scanData } from './client-data-masker';

describe('maskData', () => {
  it('masks the sample prompt from the ClientDataMasker spec', () => {
    const userInput = `Привет! Мой email: test@yandex.ru, ИНН 7701234567. 
Мой телефон +7 111 000-22-11 или +71110002211. 
Вот доступы DB_PASSWORD=31131 и пароль: qwerty12345.
Паспорт 4512 123456`;

    const { text, redacted, kinds } = maskData(userInput);
    expect(redacted).toBe(true);
    expect(text).toContain('[EMAIL_HIDDEN]');
    expect(text).not.toContain('test@yandex.ru');
    expect(text).toContain('[INN_HIDDEN]');
    expect(text).toContain('[PASSPORT_HIDDEN]');
    expect(text).not.toContain('4512 123456');
    expect(text).toMatch(/\+7[\s*()-]*\*/); // structured phone mask
    expect(text).not.toMatch(/\+7 111 000-22-11/);
    expect(text).toContain('DB_PASSWORD=*****');
    expect(text).toMatch(/пароль=\*+/i);
    expect(kinds).toEqual(
      expect.arrayContaining(['email', 'phone', 'inn', 'passport', 'credentials']),
    );
  });

  it('masks name initials', () => {
    const { text, kinds } = maskData('Документ подписал Иванов И.И. сегодня');
    expect(text).toContain('[NAME_HIDDEN]');
    expect(text).not.toContain('Иванов И.И.');
    expect(kinds).toContain('name');
  });

  it('masks card and snils', () => {
    const { text, kinds } = maskData('card 4111 1111 1111 1111 snils 123-456-789 00');
    expect(text).toContain('[CARD_HIDDEN]');
    expect(text).toContain('[SNILS_HIDDEN]');
    expect(kinds).toEqual(expect.arrayContaining(['card', 'snils']));
  });

  it('leaves clean code alone', () => {
    const src = 'const x = 1;\nfunction add(a, b) { return a + b; }';
    const { text, redacted } = maskData(src);
    expect(redacted).toBe(false);
    expect(text).toBe(src);
  });

  it('leaves reserved fixture emails unmasked', () => {
    const src = 'docs: mail@example.com a@example.org u@foo.test c@mail.example';
    const { text, redacted, kinds } = maskData(src);
    expect(redacted).toBe(false);
    expect(text).toBe(src);
    expect(kinds).not.toContain('email');
  });

  it('masks a real email next to a fixture address', () => {
    const { text, kinds } = maskData('see a@example.com and test@yandex.ru');
    expect(text).toContain('a@example.com');
    expect(text).toContain('[EMAIL_HIDDEN]');
    expect(text).not.toContain('test@yandex.ru');
    expect(kinds).toContain('email');
  });

  it('masks OpenSSH private key PEM block', () => {
    const pem = `keep
-----BEGIN OPENSSH PRIVATE KEY-----
b3BlbnNzaC1rZXktdjEAAAAABG5vbmUAAAAEbm9uZQAAAAAAAAABAAAAMwAAAAtzc2gtZW
QyNTUxOQAAACBfakekeymaterialhere
-----END OPENSSH PRIVATE KEY-----
after`;
    const { text, kinds } = maskData(pem);
    expect(text).toContain('[SSH_KEY_HIDDEN]');
    expect(text).toContain('keep');
    expect(text).toContain('after');
    expect(text).not.toContain('BEGIN OPENSSH');
    expect(kinds).toContain('ssh_key');
  });

  it('masks BEGIN header without END', () => {
    const { text, kinds } = maskData('-----BEGIN RSA PRIVATE KEY-----\nMIIEow...');
    expect(text).toContain('[SSH_KEY_HIDDEN]');
    expect(kinds).toContain('ssh_key');
  });
});

describe('maskMessageContents', () => {
  it('masks PII in user and assistant message contents', () => {
    const messages = [
      { role: 'user', content: 'Напиши на test@yandex.ru' },
      { role: 'assistant', content: 'Звоните +79001234567' },
    ];
    const masked = maskMessageContents(messages);
    expect(masked[0].content).toContain('[EMAIL_HIDDEN]');
    expect(masked[0].content).not.toContain('test@yandex.ru');
    expect(masked[1].content).toMatch(/\+7\*+/);
    expect(masked[1].content).not.toContain('9001234567');
    expect(masked[0].role).toBe('user');
    expect(masked[1].role).toBe('assistant');
  });

  it('keeps fixture emails in message contents', () => {
    const messages = [{ role: 'user', content: 'Напиши на test@example.com' }];
    const masked = maskMessageContents(messages);
    expect(masked[0].content).toContain('test@example.com');
    expect(masked[0].content).not.toContain('[EMAIL_HIDDEN]');
  });

  it('leaves non-string content unchanged', () => {
    const messages = [{ role: 'user', content: null as unknown as string }];
    const masked = maskMessageContents(messages);
    expect(masked[0].content).toBeNull();
  });

  it('does not receive system messages — caller keeps system outside the list', () => {
    const chatOnly = [
      { role: 'user', content: 'hi user@test.ru' },
      { role: 'assistant', content: 'ok' },
    ];
    const outbound = maskMessageContents(chatOnly);
    const system = 'System prompt with admin@corp.ru stays raw';
    expect(outbound.every((m) => m.role !== 'system')).toBe(true);
    expect(system).toContain('admin@corp.ru');
    expect(outbound[0].content).toContain('[EMAIL_HIDDEN]');
  });
});

describe('scanData', () => {
  it('flags stop words without requiring a value assignment', () => {
    const scan = scanData('не передавайте пароль в чат');
    expect(scan.found).toBe(true);
    expect(scan.kinds).toContain('stopword');
  });

  it('flags ssh private key header', () => {
    const scan = scanData('-----BEGIN OPENSSH PRIVATE KEY-----');
    expect(scan.found).toBe(true);
    expect(scan.kinds).toContain('ssh_key');
  });

  it('does not flag fixture emails as personal data', () => {
    const scan = scanData('mail me at user@example.com');
    expect(scan.found).toBe(false);
    expect(scan.kinds).not.toContain('email');
  });
});

describe('isFixtureEmail', () => {
  it('recognizes reserved documentation domains', () => {
    expect(isFixtureEmail('mail@example.com')).toBe(true);
    expect(isFixtureEmail('A@Example.ORG')).toBe(true);
    expect(isFixtureEmail('u@foo.test')).toBe(true);
    expect(isFixtureEmail('x@bar.invalid')).toBe(true);
    expect(isFixtureEmail('dev@app.localhost')).toBe(true);
    expect(isFixtureEmail('admin@db.local')).toBe(true);
    expect(isFixtureEmail('user@local')).toBe(true);
    expect(isFixtureEmail('c@mail.example')).toBe(true);
    expect(isFixtureEmail('test@yandex.ru')).toBe(false);
    expect(isFixtureEmail('user@gmail.com')).toBe(false);
  });
});
