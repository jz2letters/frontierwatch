const USER_CODE_ALPHABET = "BCDFGHJKLMNPQRSTVWXZ23456789";
const USER_CODE_LENGTH = 8;
const EMAIL_VERIFICATION_CODE_LENGTH = 6;

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = "";
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export async function sha256Hex(value: string | ArrayBuffer): Promise<string> {
  const encoded =
    typeof value === "string" ? new TextEncoder().encode(value) : value;
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToHex(new Uint8Array(digest));
}

export function randomBase64Url(byteLength: number): string {
  const bytes = new Uint8Array(byteLength);
  crypto.getRandomValues(bytes);
  return bytesToBase64Url(bytes);
}

export async function createPkceChallenge(verifier: string): Promise<string> {
  const encoded = new TextEncoder().encode(verifier);
  const digest = await crypto.subtle.digest("SHA-256", encoded);
  return bytesToBase64Url(new Uint8Array(digest));
}

export function generateSessionToken(): string {
  return randomBase64Url(32);
}

export function generateDeviceToken(): string {
  return `fw_${randomBase64Url(32)}`;
}

export function generateDeviceCode(): string {
  return randomBase64Url(32);
}

export function generateUserCode(): string {
  const alphabetLength = USER_CODE_ALPHABET.length;
  const maxUnbiased = 256 - (256 % alphabetLength);
  const chars: string[] = [];
  const buffer = new Uint8Array(16);

  while (chars.length < USER_CODE_LENGTH) {
    crypto.getRandomValues(buffer);
    for (const byte of buffer) {
      if (byte >= maxUnbiased) {
        continue;
      }
      const char = USER_CODE_ALPHABET[byte % alphabetLength];
      if (char !== undefined) {
        chars.push(char);
        if (chars.length === USER_CODE_LENGTH) {
          break;
        }
      }
    }
  }

  return `${chars.slice(0, 4).join("")}-${chars.slice(4).join("")}`;
}

export function generateEmailVerificationCode(): string {
  const maxUnbiased = 250;
  const digits: string[] = [];
  const buffer = new Uint8Array(16);

  while (digits.length < EMAIL_VERIFICATION_CODE_LENGTH) {
    crypto.getRandomValues(buffer);
    for (const byte of buffer) {
      if (byte >= maxUnbiased) {
        continue;
      }
      digits.push(String(byte % 10));
      if (digits.length === EMAIL_VERIFICATION_CODE_LENGTH) {
        break;
      }
    }
  }

  return digits.join("");
}

export function normalizeUserCode(input: string): string | null {
  const compact = input.trim().toUpperCase().replaceAll(/[\s-]+/g, "");
  if (!/^[A-Z0-9]{8}$/.test(compact)) {
    return null;
  }
  return `${compact.slice(0, 4)}-${compact.slice(4)}`;
}

export function timingSafeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < aBytes.length; i += 1) {
    diff |= (aBytes[i] ?? 0) ^ (bBytes[i] ?? 0);
  }
  return diff === 0;
}
