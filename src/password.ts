// PBKDF2 via WebCrypto: native, so it fits the Workers CPU limit (bcrypt in JS does not).
// 100k is the most iterations Workers allows.
const ITERATIONS = 100_000

const b64 = (b: Uint8Array) => btoa(String.fromCharCode(...b))
const unb64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0))

async function derive(password: string, salt: Uint8Array<ArrayBuffer>) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits'])
  return new Uint8Array(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations: ITERATIONS }, key, 256))
}

export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16))
  return `${b64(salt)}$${b64(await derive(password, salt))}`
}

export async function verifyPassword(password: string, stored: string) {
  const [salt, hash] = stored.split('$')
  return crypto.subtle.timingSafeEqual(await derive(password, unb64(salt)), unb64(hash))
}
