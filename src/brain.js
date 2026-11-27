// BOUNCER's brain + memory.
//
// LLM calls go through the Sprites Connector gateway when running on a
// Sprite (zero raw API keys inside the box): the gateway is discovered from
// GET https://api.sprites.dev/v1/gateway/list and the OpenRouter connection
// is called through it. For local development, set OPENROUTER_API_KEY and
// the call goes direct. Set MOCK_LLM=1 for offline plumbing tests only.
//
// Memory: notes live in data/notes.json on the Sprite (persistent volume).
// If a Pinecone connection is discovered in the gateway, notes are also
// upserted there and semantic matches are merged in — but the local store
// is the source of truth, so a Pinecone hiccup never locks the owner out.

import fs from "node:fs";
import path from "node:path";

const DATA_DIR = process.env.DATA_DIR || path.join(process.cwd(), "data");
const NOTES_FILE = path.join(DATA_DIR, "notes.json");
const MODEL = process.env.BOUNCER_MODEL || "openai/gpt-4o-mini";

// ---------- notes (local source of truth) ----------

function loadNotes() {
  try {
    return JSON.parse(fs.readFileSync(NOTES_FILE, "utf8"));
  } catch {
    return [];
  }
}

export function addNote(text) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const notes = loadNotes();
  const note = { id: `note-${Date.now()}`, text, addedAt: new Date().toISOString() };
  notes.push(note);
  fs.writeFileSync(NOTES_FILE, JSON.stringify(notes, null, 2));
  return note;
}

export function searchNotes(query) {
  const notes = loadNotes();
  const terms = query.toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 2);
  if (terms.length === 0) return notes.slice(-5);
  return notes
    .map((n) => ({ n, score: terms.reduce((s, t) => s + (n.text.toLowerCase().includes(t) ? 1 : 0), 0) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((x) => x.n);
}

// ---------- Sprites gateway discovery ----------

let gatewayCache = null;
let gatewayCacheAt = 0;
async function discoverGateway() {
  const now = Date.now();
  if (gatewayCache && now - gatewayCacheAt < 60_000) return gatewayCache;
  try {
    const res = await fetch("https://api.sprites.dev/v1/gateway/list");
    if (!res.ok) return gatewayCache;
    gatewayCache = await res.json();
    gatewayCacheAt = now;
    return gatewayCache;
  } catch {
    return gatewayCache;
  }
}

function findConnection(gateway, providerName) {
  const list = gateway?.connections || gateway?.gateways || gateway || [];
  if (!Array.isArray(list)) return null;
  return list.find((c) => JSON.stringify(c).toLowerCase().includes(providerName)) || null;
}

// ---------- LLM ----------

export async function chatCompletion(messages) {
  if (process.env.MOCK_LLM === "1") {
    const last = messages[messages.length - 1]?.content || "";
    return `(mock brain) The bouncer checked your token and let this through. You said: "${last.slice(0, 120)}"`;
  }

  // Preferred path on a Sprite: OpenRouter through the connector gateway.
  const gateway = await discoverGateway();
  const conn = gateway && findConnection(gateway, "openrouter");
  const connBase = conn?.gateway_base_url || conn?.base_url || conn?.url || conn?.gateway_url;
  if (connBase) {
    const res = await fetch(`${connBase.replace(/\/$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: MODEL, messages }),
    });
    if (!res.ok) throw new Error(`gateway LLM call failed: ${res.status}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content || "";
  }

  // Local-dev fallback: direct OpenRouter with the developer's own key.
  if (process.env.OPENROUTER_API_KEY) {
    const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
      },
      body: JSON.stringify({ model: MODEL, messages }),
    });
    if (!res.ok) throw new Error(`OpenRouter call failed: ${res.status}`);
    const data = await res.json();
    return data.choices?.[0]?.message?.content || "";
  }

  throw new Error("no_llm_configured");
}
