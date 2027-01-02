export function isCredentialReference(value: string): boolean {
  return /^(keychain|env|credential|credential-ref|api-key-ref):[A-Za-z0-9_.:/-]+$/.test(value);
}

export function isMaskedSecret(value: string): boolean {
  return value.includes("...") || /^\*+$/.test(value);
}

export function isSafeApiKeyRef(value: string): boolean {
  const trimmed = value.trim();
  return trimmed.length === 0 || isCredentialReference(trimmed) || isMaskedSecret(trimmed);
}

export function isAllowedOcrEndpoint(endpoint: string | undefined): boolean {
  if (!endpoint || endpoint.trim().length === 0) {
    return false;
  }

  try {
    const parsed = new URL(endpoint.trim());
    if (!parsed.hostname) {
      return false;
    }

    if (parsed.protocol === "https:") {
      return true;
    }

    return parsed.protocol === "http:" && isLoopbackHost(parsed.hostname);
  } catch {
    return false;
  }
}

function isLoopbackHost(hostname: string): boolean {
  const normalized = hostname.toLowerCase().replace(/^\[(.*)\]$/, "$1");
  return normalized === "localhost" || normalized === "::1" || isLoopbackIpv4Address(normalized);
}

function isLoopbackIpv4Address(hostname: string): boolean {
  const octets = hostname.split(".");
  if (octets.length !== 4) {
    return false;
  }

  const numbers = octets.map((octet) => {
    if (!/^\d+$/.test(octet)) {
      return Number.NaN;
    }
    return Number(octet);
  });

  return numbers.every((octet) => Number.isInteger(octet) && octet >= 0 && octet <= 255) && numbers[0] === 127;
}

/** Strict subset for the future local-only probe. Do not rely on URL's host normalization:
 * only exact literal loopback, explicit canonical port and simple path are eligible.
 * HTTPS and other existing endpoints remain in the existing cloud/consent path. */
export function canonicalLocalOcrEndpoint(endpoint: string | undefined): string | undefined {
  if (!endpoint || endpoint.length > 512 || endpoint !== endpoint.trim()) return undefined;
  const match = /^http:\/\/(127\.0\.0\.1|\[::1\]):([1-9][0-9]{0,4})(\/.*)?$/.exec(endpoint);
  if (!match || Number(match[2]) > 65535) return undefined;
  const path = (match[3] ?? "").replace(/\/$/, "");
  if (path && !path.slice(1).split("/").every(segment => /^[A-Za-z0-9._~-]+$/.test(segment) && segment !== "." && segment !== "..")) {
    return undefined;
  }
  return `http://${match[1]}:${match[2]}${path}`;
}

/** Migration metadata only: an explicit cloud setting is never inferred local.
 * Unknown/malformed deployment values are not promoted to local. */
export function inferOcrServiceDeployment(endpoint: string | undefined, stored: unknown): "cloud" | "local" {
  if (stored !== undefined && stored !== "local") return "cloud";
  return canonicalLocalOcrEndpoint(endpoint) === undefined ? "cloud" : "local";
}
