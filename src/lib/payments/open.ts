import { isDesktop } from '../platform/detect';

/** Web stays on the IDE origin. Desktop opens the site in the system browser. */
export function openPaymentsPage(): void {
  if (isDesktop()) {
    void import('../auth/desktop-login').then((m) => m.openDesktopPayments());
    return;
  }
  window.location.href = '/payments/';
}
