# BOUNCER — a personal agent with a bouncer

**No token, no entry.**

BOUNCER is a personal agent that lives on a [Fly.io Sprite](https://fly.io/docs/sprites/) and refuses to work for just anyone. Every caller must present a **capability token**: an Ed25519-signed pass that says *who* may act, *what* they may do (scopes), and *until when* (expiry, usually minutes). No valid pass → the bouncer denies the request, fail-closed, and the LLM is never even called. Valid pass → the agent answers, using the owner's notes. Expired or forged pass → denied, with prejudice.

Built for **Hacksgiving 2026** (Fly.io), during Hacksgiving week.

## Why

Personal agents are about to hold our notes, files, and tools — yet most of them answer anyone who can reach the URL. BOUNCER applies the oldest security model in nightlife to the newest software: a door, a list, and passes that are scoped, signed, and short-lived. It miniaturizes the delegated-capability pattern from [ANONYMESH](https://github.com/wadezigh96/anonymesh) (agentic identity infrastructure) into one small, demo-able service.

## How it works

- **Passes** (`src/token.js`): payload `{iss, sub, scopes, iat, exp, jti}`, Ed25519-signed on first-boot keys stored only on the Sprite. Token format: `base64url(payload).base64url(signature)`. Anyone can verify a pass against `GET /pubkey`.
- **The door** (`src/server.js`): `POST /ask` verifies signature → expiry → scope *before* any tool or model call. The scope a request needs is inferred from the ask (`notes:read` for memory questions, `chat` otherwise). Denials are final and funny; admissions are curt.
- **Owner powers**: `POST /issue` and `POST /notes` require the `x-owner-password` header (`OWNER_PASSWORD`). The owner mints passes and stocks the memory; guests can do neither.
- **Brain**: on a Sprite, LLM calls go through the **Sprites Connector gateway** (OpenRouter connection) — zero raw API keys inside the box. Locally, set `OPENROUTER_API_KEY` for direct calls, or `MOCK_LLM=1` for offline plumbing tests.
- **Memory**: notes persist in `data/notes.json` on the Sprite; keyword search feeds the relevant notes into the prompt. (Pinecone connector sync is the planned upgrade path; the local store is the source of truth so a connector hiccup never locks the owner out.)

## Run it

```bash
OWNER_PASSWORD=change-me node src/server.js
# open http://localhost:8080
```

On a Sprite: create the Sprite, copy this repo in, set `OWNER_PASSWORD`, run `node src/server.js` as a service, and enable the OpenRouter connector for your organization in the Fly dashboard.

## Demo script (2 minutes)

1. Ask the agent about the notes **without a pass** → DENIED ("No token, no entry.").
2. As owner, add a note, then issue a **5-minute pass** with `chat` + `notes:read`.
3. Ask again **with the pass** → ADMITTED, answer grounded in the note.
4. Issue a **5-second pass**, wait, ask again → DENIED (expired).
5. Flip one character in a pass → DENIED (forged signature).

## Threat model, briefly

Fail-closed everywhere: malformed, forged, expired, or under-scoped passes all deny, and the model is never invoked on a denial. Passes are bearer tokens by design — short TTLs and narrow scopes are the mitigation, exactly like a nightclub stamp that washes off. The owner password is the root of trust for minting; keep it out of the repo (it lives in the Sprite's environment).

## License

MIT
