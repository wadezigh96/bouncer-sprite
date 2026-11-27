// BOUNCER — a personal agent with a bouncer.
//
// The agent lives on a Fly.io Sprite and is fail-closed: it does NOTHING
// for a caller until the caller presents a valid capability token
// (Ed25519-signed, scoped, expiring). The bouncer persona delivers the
// verdicts; the cryptography makes them real.
//
// Routes:
//   GET  /            the club door (single-page UI)
//   GET  /pubkey      the bouncer's Ed25519 public key (verify tokens yourself)
//   POST /issue       owner-only: mint a token { sub, scopes, ttlSeconds }
//   POST /notes       owner-only: add a note to the agent's memory
//   POST /ask         { token, message } -> the agent answers IF the token
//                     verifies and carries the scope the request needs

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { issueToken, verifyToken, publicKeyPem } from "./token.js";
import { addNote, searchNotes, chatCompletion } from "./brain.js";

const PORT = process.env.PORT || 8080;
const OWNER_PASSWORD = process.env.OWNER_PASSWORD || "";
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX_HTML = fs.readFileSync(path.join(__dirname, "..", "public", "index.html"), "utf8");

const ROASTS = {
  no_token: "No token, no entry. This is a private club, not a public park.",
  malformed: "That pass is printed on a napkin. Denied.",
  bad_signature: "Forged pass. Bold. Also: denied.",
  expired: "Your pass expired. The velvet rope remains closed.",
  missing_scope: "Your pass doesn't cover that room. Denied.",
  no_llm_configured: "The club's lights aren't wired yet (no LLM connector). Even the bouncer can't help you.",
};

function isOwner(req) {
  return OWNER_PASSWORD.length > 0 && req.headers["x-owner-password"] === OWNER_PASSWORD;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}"));
      } catch (e) {
        reject(e);
      }
    });
    req.on("error", reject);
  });
}

function send(res, status, obj) {
  const body = typeof obj === "string" ? obj : JSON.stringify(obj);
  res.writeHead(status, { "content-type": typeof obj === "string" ? "text/html" : "application/json" });
  res.end(body);
}

// Decide which scope a request needs, from what the user is asking for.
function requiredScopeFor(message) {
  const m = (message || "").toLowerCase();
  if (/\b(note|notes|remember|my list|my stuff|what did i|remind me)\b/.test(m)) return "notes:read";
  return "chat";
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  try {
    if (req.method === "GET" && url.pathname === "/") return send(res, 200, INDEX_HTML);
    if (req.method === "GET" && url.pathname === "/health") return send(res, 200, { ok: true, agent: "bouncer" });
    if (req.method === "GET" && url.pathname === "/pubkey") {
      res.writeHead(200, { "content-type": "text/plain" });
      return res.end(publicKeyPem());
    }

    if (req.method === "POST" && url.pathname === "/issue") {
      if (!isOwner(req)) return send(res, 401, { ok: false, error: "owner_only" });
      const body = await readBody(req);
      const scopes = Array.isArray(body.scopes) && body.scopes.length ? body.scopes : ["chat"];
      const ttlSeconds = Math.min(Math.max(parseInt(body.ttlSeconds || "300", 10), 5), 3600);
      const { token, payload } = issueToken({ sub: body.sub || "guest", scopes, ttlSeconds });
      return send(res, 200, { ok: true, token, payload });
    }

    if (req.method === "POST" && url.pathname === "/notes") {
      if (!isOwner(req)) return send(res, 401, { ok: false, error: "owner_only" });
      const body = await readBody(req);
      if (!body.text) return send(res, 400, { ok: false, error: "text_required" });
      const note = addNote(String(body.text));
      return send(res, 200, { ok: true, note });
    }

    if (req.method === "POST" && url.pathname === "/ask") {
      const body = await readBody(req);
      const scope = requiredScopeFor(body.message);
      const verdict = verifyToken(body.token, scope);
      if (!verdict.ok) {
        // Fail-closed: the LLM is never called without a valid token.
        return send(res, 403, {
          ok: false,
          verdict: "DENIED",
          reason: verdict.reason,
          bouncer: ROASTS[verdict.reason] || "Denied.",
          neededScope: scope,
        });
      }
      const notes = scope === "notes:read" ? searchNotes(body.message) : [];
      const context = notes.length
        ? `\n\nRelevant notes from the owner's memory:\n${notes.map((n) => `- ${n.text}`).join("\n")}`
        : "";
      try {
        const reply = await chatCompletion([
          {
            role: "system",
            content:
              "You are BOUNCER's agent: a curt, dry-witted club bouncer who has verified the caller's pass and now serves them efficiently. Keep answers short. Never mention tokens or scopes unless asked." +
              context,
          },
          { role: "user", content: String(body.message || "") },
        ]);
        return send(res, 200, {
          ok: true,
          verdict: "ADMITTED",
          sub: verdict.payload.sub,
          scopes: verdict.payload.scopes,
          expiresAt: verdict.payload.exp,
          reply,
        });
      } catch (e) {
        return send(res, 503, { ok: false, verdict: "ERROR", reason: String(e.message || e), bouncer: ROASTS.no_llm_configured });
      }
    }

    return send(res, 404, { ok: false, error: "not_found" });
  } catch (e) {
    return send(res, 500, { ok: false, error: String(e.message || e) });
  }
});

server.listen(PORT, () => {
  console.log(`BOUNCER is on the door at http://localhost:${PORT}`);
  if (!OWNER_PASSWORD) console.log("WARNING: OWNER_PASSWORD is not set — nobody can mint tokens or add notes.");
});
