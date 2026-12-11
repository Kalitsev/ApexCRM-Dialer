/**
 * Deep links — the web's fallback when the local server can't be reached from the browser,
 * and the way to start an installed app that is not running:
 *
 *   apexcrm-dialer://show
 *   apexcrm-dialer://call/number?phone=15095550100
 *   apexcrm-dialer://call/contact?contactId=…&phone=…&inboxId=…&threadId=…
 */
import type { DialerCommand } from '../shared/bridge';
import { DIAL_MAX_DIGITS, PROTOCOL } from './config';

const ID_PATTERN = /^[\w-]{1,64}$/;

export function findDeepLink(argv: readonly string[]): string | undefined {
  return argv.find(arg => arg.startsWith(`${PROTOCOL}://`));
}

export function parseDeepLink(link: string): DialerCommand | null {
  let url: URL;
  try {
    url = new URL(link);
  } catch {
    return null;
  }
  if (url.protocol !== `${PROTOCOL}:`) {
    return null;
  }
  const route = `${url.hostname}${url.pathname}`.replace(/\/+$/, '');
  const id = (name: string): string | undefined => {
    const value = url.searchParams.get(name);
    return value && ID_PATTERN.test(value) ? value : undefined;
  };
  const digits = (url.searchParams.get('phone') ?? '').replace(/\D/g, '');
  const phone = digits && digits.length <= DIAL_MAX_DIGITS ? digits : undefined;

  switch (route) {
    case 'call/number':
      return phone ? { type: 'call-number', phone } : { type: 'show' };
    case 'call/contact': {
      const contactId = id('contactId');
      if (!contactId) {
        return phone ? { type: 'call-number', phone } : { type: 'show' };
      }
      return { type: 'call-contact', contactId, phone, inboxId: id('inboxId'), threadId: id('threadId') };
    }
    default:
      return { type: 'show' };
  }
}
