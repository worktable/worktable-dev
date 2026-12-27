import {
  createCipheriv,
  createECDH,
  createHash,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from "node:crypto"

// Web Push from this server straight to a phone's push service: the message
// is encrypted for the phone (RFC 8291) and signed with this server's own key
// (RFC 8292), so Google carries it without being able to read it.

const CURVE = "prime256v1"
/** One record holds the whole message. */
const RECORD_SIZE = 4096
const TOKEN_SECONDS = 12 * 60 * 60
const SEND_TIMEOUT_MS = 10_000
/** Waits before each new try, for a push service that is briefly busy. */
const RETRY_WAITS_MS = [1_000, 4_000]

/** This server's signing key, both parts base64url. */
export interface PushKeys {
  publicKey: string
  privateKey: string
}

export interface PushTarget {
  endpoint: string
  /** The phone's public key and shared secret, base64url. */
  p256dh: string
  auth: string
}

export interface PushOptions {
  ttlSeconds: number
  urgency: "high" | "low"
  /** A later message with the same topic replaces one not yet delivered. */
  topic: string
}

/** "gone": the push service no longer knows this phone. */
export type PushOutcome = "sent" | "gone" | "failed"

export function createPushKeys(): PushKeys {
  const pair = createECDH(CURVE)
  pair.generateKeys()
  return {
    publicKey: pair.getPublicKey("base64url"),
    privateKey: paddedPrivateKey(pair.getPrivateKey()),
  }
}

/** The curve's private keys are 32 bytes; node drops leading zeros. */
function paddedPrivateKey(key: Buffer): string {
  return Buffer.concat([Buffer.alloc(32 - key.length), key]).toString(
    "base64url"
  )
}

/** Whether this is an uncompressed point that lies on the curve. */
export function isPushPublicKey(value: string): boolean {
  const key = Buffer.from(value, "base64url")
  if (key.length !== 65 || key[0] !== 4) return false
  try {
    const probe = createECDH(CURVE)
    probe.generateKeys()
    probe.computeSecret(key)
    return true
  } catch {
    return false
  }
}

/** RFC 8291 encryption in one aes128gcm record (RFC 8188). */
export function encryptPush(
  text: string,
  target: Pick<PushTarget, "p256dh" | "auth">,
  /** Fixed by a test; otherwise fresh for every message. */
  fixed?: { salt: Buffer; privateKey: Buffer }
): Buffer {
  const phoneKey = Buffer.from(target.p256dh, "base64url")
  const sender = createECDH(CURVE)
  if (fixed) sender.setPrivateKey(fixed.privateKey)
  else sender.generateKeys()
  const senderKey = sender.getPublicKey()
  const salt = fixed?.salt ?? randomBytes(16)
  const secret = derive(
    sender.computeSecret(phoneKey),
    Buffer.from(target.auth, "base64url"),
    Buffer.concat([Buffer.from("WebPush: info\0"), phoneKey, senderKey]),
    32
  )
  const key = derive(
    secret,
    salt,
    Buffer.from("Content-Encoding: aes128gcm\0"),
    16
  )
  const nonce = derive(
    secret,
    salt,
    Buffer.from("Content-Encoding: nonce\0"),
    12
  )
  const cipher = createCipheriv("aes-128-gcm", key, nonce)
  const header = Buffer.alloc(21)
  salt.copy(header)
  header.writeUInt32BE(RECORD_SIZE, 16)
  header[20] = senderKey.length
  return Buffer.concat([
    header,
    senderKey,
    // 2 marks the last record.
    cipher.update(Buffer.concat([Buffer.from(text), Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ])
}

function derive(key: Buffer, salt: Buffer, info: Buffer, length: number) {
  return Buffer.from(hkdfSync("sha256", key, salt, info, length))
}

function authorization(keys: PushKeys, endpoint: string): string {
  const point = Buffer.from(keys.publicKey, "base64url")
  const signer = createPrivateKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
      d: keys.privateKey,
    },
  })
  const part = (value: object) =>
    Buffer.from(JSON.stringify(value)).toString("base64url")
  const claims = `${part({ typ: "JWT", alg: "ES256" })}.${part({
    aud: new URL(endpoint).origin,
    exp: Math.floor(Date.now() / 1000) + TOKEN_SECONDS,
    sub: "https://worktable.dev",
  })}`
  const signature = sign("sha256", Buffer.from(claims), {
    key: signer,
    dsaEncoding: "ieee-p1363",
  }).toString("base64url")
  return `vapid t=${claims}.${signature}, k=${keys.publicKey}`
}

/** A topic holds at most 32 base64url characters. */
export function pushTopic(name: string): string {
  return createHash("sha256").update(name).digest("base64url").slice(0, 32)
}

/** Send one message, trying again briefly only when the service is busy. */
export async function sendPush(
  keys: PushKeys,
  target: PushTarget,
  text: string,
  options: PushOptions
): Promise<PushOutcome> {
  const body = encryptPush(text, target)
  for (let attempt = 0; ; attempt += 1) {
    let status = 0
    try {
      const response = await fetch(target.endpoint, {
        method: "POST",
        headers: {
          Authorization: authorization(keys, target.endpoint),
          "Content-Encoding": "aes128gcm",
          "Content-Type": "application/octet-stream",
          TTL: String(options.ttlSeconds),
          Urgency: options.urgency,
          Topic: options.topic,
        },
        body: new Uint8Array(body),
        redirect: "error",
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
      status = response.status
      await response.body?.cancel()
    } catch {
      // No answer: `status` stays 0.
    }
    if (status >= 200 && status < 300) return "sent"
    if (status === 404 || status === 410) return "gone"
    const wait = RETRY_WAITS_MS[attempt]
    const busy = status === 429 || status >= 500
    if (!busy || wait === undefined) {
      console.warn(`[phone-alerts] not sent: ${status || "no answer"}`)
      return "failed"
    }
    await new Promise((resolve) => setTimeout(resolve, wait).unref?.())
  }
}
