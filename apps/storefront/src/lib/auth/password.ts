import "server-only"

import crypto from "node:crypto"

const SCRYPT_KEYLEN = 64
const SCRYPT_OPTIONS: crypto.ScryptOptions = {
  N: 16384,
  r: 8,
  p: 1,
  maxmem: 32 * 1024 * 1024,
}

export const MIN_PASSWORD_LENGTH = 8
export const MAX_PASSWORD_LENGTH = 128
// Longer than any password accepted before; nothing above it is ever hashed.
export const MAX_LOGIN_PASSWORD_LENGTH = 1024

// Checked when there is no hash, so that the answer takes as long as for one.
const DUMMY_HASH = `${"0".repeat(32)}:${"0".repeat(SCRYPT_KEYLEN * 2)}`

// The synchronous version would block every other request of the instance.
function deriveKey(password: string, salt: string) {
  return new Promise<Buffer>((resolve, reject) => {
    crypto.scrypt(
      password.normalize("NFKC"),
      salt,
      SCRYPT_KEYLEN,
      SCRYPT_OPTIONS,
      (err, key) => (err ? reject(err) : resolve(key))
    )
  })
}

export async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16).toString("hex")
  const derivedKey = await deriveKey(password, salt)
  return `${salt}:${derivedKey.toString("hex")}`
}

export async function verifyPassword(
  password: string,
  storedHash: string | null | undefined
): Promise<boolean> {
  if (password.length > MAX_LOGIN_PASSWORD_LENGTH) return false
  try {
    const [salt, key] = (storedHash || DUMMY_HASH).split(":")
    if (!salt || !key) return false
    const derivedKey = await deriveKey(password, salt)
    const keyBuffer = Buffer.from(key, "hex")
    if (keyBuffer.length !== derivedKey.length) return false
    const equal = crypto.timingSafeEqual(
      new Uint8Array(keyBuffer),
      new Uint8Array(derivedKey)
    )
    return equal && !!storedHash
  } catch {
    return false
  }
}

export function isValidPassword(password: string): boolean {
  return (
    typeof password === "string" &&
    password.length <= MAX_PASSWORD_LENGTH &&
    password.trim().length >= MIN_PASSWORD_LENGTH
  )
}
