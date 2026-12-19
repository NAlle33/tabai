/** Suffixes that no public registry delegates; routers, NAS boxes, ad blockers and test setups answer them locally. */
const LOCAL_SUFFIX = /\.(localhost|local|internal|lan|home\.arpa|home|corp|box|hole|localdomain|intranet|private|test|invalid)$/;
/** A host as DNS resolves it: lower case, without IPv6 brackets, and without its trailing dots, which all name the same host. */
export const webHost = (hostname: string) => hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.+$/, '');
/** The eight 16-bit groups of an IPv6 literal, an embedded IPv4 tail included, or undefined when it is not one. */
function ipv6Groups(host: string): number[] | undefined {
  const tail = host.match(/^(.*:)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  const bytes = tail ? tail.slice(2).map(Number) : [];
  if (bytes.some(byte => byte > 255)) return undefined;
  const text = tail ? `${tail[1]}${(bytes[0] * 256 + bytes[1]).toString(16)}:${(bytes[2] * 256 + bytes[3]).toString(16)}` : host;
  const halves = text.split('::');
  if (halves.length > 2) return undefined;
  const [head, rest] = halves.map(half => half ? half.split(':') : []);
  const missing = 8 - head.length - (rest?.length ?? 0);
  if (rest ? missing < 1 : missing !== 0) return undefined;
  const groups = [...head, ...Array<string>(rest ? missing : 0).fill('0'), ...(rest ?? [])];
  return groups.every(group => /^[0-9a-f]{1,4}$/.test(group)) ? groups.map(group => parseInt(group, 16)) : undefined;
}
/**
 * Loopback, private, link-local and local-only names: the user's router, NAS, Ollama, Tabai's own ports.
 * A name without a dot is resolved through the local search domain or the router, never the public DNS,
 * and a name with an empty label is no public name.
 */
export function assistantWebLocalHost(hostname: string): boolean {
  const host = webHost(hostname);
  if (['localhost', '0.0.0.0'].includes(host) || LOCAL_SUFFIX.test(host)) return true;
  const v4 = host.match(/^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    return a === 0 || a === 10 || a === 127 || a === 169 && b === 254 || a === 172 && b >= 16 && b <= 31 || a === 192 && b === 168 || a === 100 && b >= 64 && b <= 127;
  }
  if (host.includes(':')) {
    // An address that cannot be read is refused rather than guessed at.
    const groups = ipv6Groups(host);
    if (!groups) return true;
    const zeros = (count: number) => groups.slice(0, count).every(group => group === 0);
    // ::/96 (unspecified, loopback, IPv4-compatible), IPv4-mapped, unique local fc00::/7, and fe80::/9 (link-local and site-local).
    return zeros(6) || zeros(5) && groups[5] === 0xffff || (groups[0] & 0xfe00) === 0xfc00 || (groups[0] & 0xff80) === 0xfe80;
  }
  return !host.includes('.') || host.split('.').includes('');
}
