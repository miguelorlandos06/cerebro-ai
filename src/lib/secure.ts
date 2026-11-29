import {
  createCipheriv,
  createDecipheriv,
  randomBytes,
  scryptSync,
} from "crypto";

// Clave AES-256 derivada del secret de entorno (para tokens de GitHub/Telegram en reposo)
const KEY = scryptSync(
  process.env.ENCRYPTION_KEY || "cerebro-dev-encryption-key",
  "cerebro-ia-salt",
  32,
);

/** Cifra un secreto con AES-256-GCM: "iv.tag.datos" en base64 */
export function encryptSecret(plain: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", KEY, iv);
  const enc = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return [iv.toString("base64"), tag.toString("base64"), enc.toString("base64")].join(".");
}

/** Descifra un secreto cifrado con encryptSecret; null si es inválido */
export function decryptSecret(stored: string): string | null {
  try {
    const [ivb, tagb, datab] = stored.split(".");
    if (!ivb || !tagb || !datab) return null;
    const decipher = createDecipheriv("aes-256-gcm", KEY, Buffer.from(ivb, "base64"));
    decipher.setAuthTag(Buffer.from(tagb, "base64"));
    const dec = Buffer.concat([
      decipher.update(Buffer.from(datab, "base64")),
      decipher.final(),
    ]);
    return dec.toString("utf8");
  } catch {
    return null;
  }
}

export interface GitHubScopes {
  read: boolean;
  write: boolean;
  full: boolean;
}

export function defaultScopes(): GitHubScopes {
  return { read: true, write: false, full: false };
}
