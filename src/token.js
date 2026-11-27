// Capability tokens for BOUNCER.
//
// A token is a delegated capability: an Ed25519-signed JSON payload stating
// WHO may act (sub), WHAT they may do (scopes), and UNTIL WHEN (exp).
// Format: base64url(payload) + "." + base64url(signature)
// The signing keypair is generated on first boot and stored under data/
// (on the Sprite this persists; the private key never leaves the box).

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const KEY_FILE = path.join(DATA_DIR, "bouncer-keys.json");

function loadOrCreateKeys() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(KEY_FILE)) {
    const saved = JSON.parse(fs.readFileSync(KEY_FILE, "utf8"));
    return {
      publicKey: crypto.createPublicKey(saved.publicKeyPem),
      privateKey: crypto.createPrivateKey(saved.privateKeyPem),
      publicKeyPem: saved.publicKeyPem,
    };
  }
  const { publicKey, privateKey } = crypto.generateKeyPairSync("ed25519");
  const publicKeyPem = publicKey.export({ type: "spki", format: "pem" });
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" });
  fs.writeFileSync(KEY_FILE, JSON.stringify({ publicKeyPem, privateKeyPem }, null, 2), { mode: 0o600 });
  return { publicKey, privateKey, publicKeyPem };
}

const keys = loadOrCreateKeys();

export function publicKeyPem() {
  return keys.publicKeyPem;
}

const b64u = (buf) => Buffer.from(buf).toString("base64url");

export function issueToken({ sub = "guest", scopes = [], ttlSeconds = 300 }) {
  const now = Math.floor(Date.now() / 1000);
  const payload = {
    iss: "bouncer",
    sub,
    scopes,
    iat: now,
    exp: now + ttlSeconds,
    jti: crypto.randomBytes(8).toString("hex"),
  };
  const payloadPart = b64u(JSON.stringify(payload));
  const signature = crypto.sign(null, Buffer.from(payloadPart), keys.privateKey);
  return { token: `${payloadPart}.${b64u(signature)}`, payload };
}

// Returns { ok: true, payload } or { ok: false, reason }.
// Verification is fail-closed: any anomaly is a denial.
export function verifyToken(token, requiredScope) {
  if (!token || typeof token !== "string") return { ok: false, reason: "no_token" };
  const parts = token.split(".");
  if (parts.length !== 2) return { ok: false, reason: "malformed" };
  const [payloadPart, sigPart] = parts;
  let valid = false;
  try {
    valid = crypto.verify(null, Buffer.from(payloadPart), keys.publicKey, Buffer.from(sigPart, "base64url"));
  } catch {
    return { ok: false, reason: "bad_signature" };
  }
  if (!valid) return { ok: false, reason: "bad_signature" };
  let payload;
  try {
    payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  const now = Math.floor(Date.now() / 1000);
  if (!payload.exp || payload.exp <= now) return { ok: false, reason: "expired", payload };
  if (requiredScope && !(payload.scopes || []).includes(requiredScope)) {
    return { ok: false, reason: "missing_scope", payload };
  }
  return { ok: true, payload };
}
