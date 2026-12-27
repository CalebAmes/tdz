// Where a push message may be sent. A subscription's endpoint comes from a browser; the server
// then POSTs to it, so it must be a push service out on the internet — never this machine, the
// home network, the tailnet or a cloud metadata address. (config "pushAllowPrivate" lifts this for
// a relay of one's own, and for tests.)
import { lookup } from "node:dns";
import type { LookupAddress } from "node:dns";
import { BlockList, isIP } from "node:net";
import type { LookupFunction } from "node:net";

const NOT_PUBLIC = new BlockList();
for (const [network, prefix] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16], ["172.16.0.0", 12],
  ["192.0.0.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15], ["224.0.0.0", 3], // …/3: multicast and everything reserved above it
] as const) NOT_PUBLIC.addSubnet(network, prefix, "ipv4");
for (const [network, prefix] of [["::", 127], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2001:db8::", 32]] as const) NOT_PUBLIC.addSubnet(network, prefix, "ipv6");

/** True for an address out on the internet: not loopback, link-local, private, carrier-grade NAT (tailnets), multicast or reserved. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !NOT_PUBLIC.check(address, "ipv4");
  if (family !== 6) return false;
  // An IPv4 address in IPv6 clothing is judged as the IPv4 address it is.
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return mapped ? !NOT_PUBLIC.check(mapped[1]!, "ipv4") : !NOT_PUBLIC.check(address, "ipv6") && !/^::ffff:/i.test(address);
}

/** Why a host name cannot be a public push service by its looks alone; null when it may be one. */
export function hostProblem(hostname: string): string | null {
  const name = hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(name.replace(/^\[|\]$/g, "")) !== 0) return "is an address, not the name of a push service";
  if (name === "localhost" || name.endsWith(".localhost") || name.endsWith(".local") || name.endsWith(".internal") || !name.includes(".")) return "is a name on this machine or network, not a push service";
  return null;
}

/**
 * What a name resolves to right now: "public", "private" (at least one address that is not out on
 * the internet) or "unknown" (it could not be looked up in time — offline, say).
 */
export function resolveKind(hostname: string, timeoutMs = 3000): Promise<"public" | "private" | "unknown"> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve("unknown"), timeoutMs);
    lookup(hostname, { all: true }, (err, addresses) => {
      clearTimeout(timer);
      if (err || addresses.length === 0) return resolve("unknown");
      resolve(addresses.every((found) => isPublicAddress(found.address)) ? "public" : "private");
    });
  });
}

export const PRIVATE_ADDRESS = "EPRIVATEADDRESS";

/**
 * The name lookup for the connection itself: fails when the name leads anywhere that is not
 * public. Checked here, not beforehand, so that the address that was checked is the one connected to.
 */
export const publicLookup: LookupFunction = (hostname, options, callback) => {
  lookup(hostname, { ...options, all: true }, (err, found) => {
    const addresses = found as LookupAddress[] | undefined;
    if (err || !addresses || addresses.length === 0) return callback(err ?? new Error("no address"), "", 4);
    if (!addresses.every((one) => isPublicAddress(one.address))) return callback(Object.assign(new Error(`${hostname} is not a public address`), { code: PRIVATE_ADDRESS }), "", 4);
    if (options.all) callback(null, addresses);
    else callback(null, addresses[0]!.address, addresses[0]!.family);
  });
};
