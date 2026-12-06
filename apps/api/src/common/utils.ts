import crypto from "node:crypto";

export function nowIso(): string {
  return new Date().toISOString();
}

export function walk(value: unknown, visit: (value: unknown) => void): void {
  const stack: unknown[] = [value];
  while (stack.length > 0) {
    const current = stack.pop();
    visit(current);
    if (Array.isArray(current)) {
      for (let i = current.length - 1; i >= 0; i -= 1) stack.push(current[i]);
    } else if (current && typeof current === "object") {
      const children = Object.values(current);
      for (let i = children.length - 1; i >= 0; i -= 1) stack.push(children[i]);
    }
  }
}

export function findObjectsByKey(value: unknown, key: string): unknown[] {
  const found: unknown[] = [];
  walk(value, (current: unknown) => {
    if (current && typeof current === "object" && !Array.isArray(current)) {
      if (Object.prototype.hasOwnProperty.call(current, key)) {
        found.push((current as Record<string, unknown>)[key]);
      }
    }
  });
  return found;
}

export function inspectBody(
  body: unknown,
  headers: Record<string, string | string[] | undefined>,
): { json: unknown | null; parseError: string | null } {
  const contentType = String(headers["content-type"] || "");
  if (body === undefined || body === null || !contentType.includes("application/json")) {
    return { json: null, parseError: null };
  }
  if (!Buffer.isBuffer(body)) return { json: body, parseError: null };

  try {
    return { json: JSON.parse(body.toString("utf8")), parseError: null };
  } catch (error) {
    return { json: null, parseError: (error as Error).message };
  }
}

export function collectTargetUrls(jsonBody: unknown): string[] {
  const urls: string[] = [];
  walk(jsonBody, (value: unknown) => {
    if (typeof value !== "string") return;
    if (/^https?:\/\//i.test(value)) urls.push(value);
  });
  return [...new Set(urls)];
}

const URL_SCHEME_PREFIX = /^[a-z][a-z0-9+.-]*:\/\//i;

// Target URLs for the privacy check. Firecrawl accepts a `url`/`urls` value without a scheme
// (`10.0.0.5:8080/admin`), which `collectTargetUrls` ignores, so those values get an assumed
// `http://` here. Only these keys are widened: treating every string as a host would flag
// plain words such as `markdown` as private.
export function collectPrivacyTargetUrls(jsonBody: unknown): string[] {
  const urls = collectTargetUrls(jsonBody);
  const addCandidate = (value: unknown) => {
    if (typeof value !== "string") return;
    const trimmed = value.trim();
    if (!trimmed) return;
    urls.push(URL_SCHEME_PREFIX.test(trimmed) ? trimmed : `http://${trimmed}`);
  };
  for (const key of ["url", "urls"]) {
    for (const value of findObjectsByKey(jsonBody, key)) {
      if (Array.isArray(value)) value.forEach(addCandidate);
      else addCandidate(value);
    }
  }
  return [...new Set(urls)];
}

function isPrivateHostname(hostname: string): boolean {
  let host = hostname.toLowerCase();
  // Strip IPv6 brackets so "[::1]" normalizes to "::1"
  if (host.startsWith("[") && host.endsWith("]")) {
    host = host.slice(1, -1);
  }

  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal")
  ) {
    return true;
  }

  if (host === "127.0.0.1" || host === "0.0.0.0" || host === "::1") {
    return true;
  }

  // Handle IPv4-mapped IPv6 addresses (e.g. ::ffff:192.168.1.1 or ::ffff:c0a8:101)
  if (host.startsWith("::ffff:")) {
    const suffix = host.slice(7);
    const ipv4Decimal = suffix.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
    if (ipv4Decimal) {
      host = suffix;
    } else {
      const parts = suffix.split(":");
      if (parts.length === 2) {
        const high = parseInt(parts[0], 16);
        const low = parseInt(parts[1], 16);
        if (!Number.isNaN(high) && !Number.isNaN(low)) {
          const ip32 = ((high << 16) | low) >>> 0;
          host = `${(ip32 >>> 24) & 0xff}.${(ip32 >>> 16) & 0xff}.${(ip32 >>> 8) & 0xff}.${ip32 & 0xff}`;
        }
      }
    }
  }

  // IPv6 private/loopback ranges: fc00::/7 (ULA), fe80::/10 (link-local)
  if (host.includes(":")) {
    const firstHextet = host.split(":")[0];
    if (!firstHextet) return host === "::1" || host === "::";
    const value = parseInt(firstHextet, 16);
    if (Number.isNaN(value)) return false;
    return (value >= 0xfc00 && value <= 0xfdff) || (value >= 0xfe80 && value <= 0xfebf);
  }

  const ipv4 = host.match(/^(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  // A name without a dot (`http://grafana/`) only resolves through an internal search
  // domain or hosts file, so it is never a public target.
  if (!ipv4) return !host.replace(/\.$/, "").includes(".");

  const [, aRaw, bRaw] = ipv4;
  const a = Number(aRaw);
  const b = Number(bRaw);
  return (
    a === 10 ||
    a === 127 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

export function hasPrivateTargetUrl(urls: string[]): boolean {
  for (const item of urls) {
    try {
      const parsed = new URL(item);
      if (isPrivateHostname(parsed.hostname)) return true;
    } catch {
      continue;
    }
  }
  return false;
}

export function cryptoRandomId(): string {
  return crypto.randomUUID();
}
