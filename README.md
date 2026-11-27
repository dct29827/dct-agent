# DCT Agent — Web3 Watchdog

A read-only Web3 watchdog for Đỗ (Agent ID `dct7.ai`, X `@dct7vn`), built for
**Fly.io Hacksgiving 2026**. It lives on a Sprite, watches his BSC wallet and
StillAlive streak, and answers questions from live on-chain data only.

> **Safety: this agent never signs, sends, mints or claims anything.**
> No seed phrase, no private key, no transaction is ever requested or stored.
> Every value is labelled with its source, block number and fetch time — or
> marked `unverified`. A stale, mocked or guessed value is never shown as live.

## Hacksgiving checklist

- [x] **Runs on a Sprite** — Node stdlib only, `node server.js`, `PORT` env (default 8080). No build step, no dependencies.
- [x] **Uses at least one Sprites connector** — **Gemini (BYOK connector, free-tier key)** is the LLM brain for `POST /api/chat`, via the **native** `generateContent` API through the Sprites gateway (`https://api.sprites.dev/v1/gateway/gemini/<connection_id>/v1beta/models/<model>:generateContent`, model `gemini-3-flash-preview`); the gateway adds the key, so no API key ever lives on the Sprite. No `Authorization` header is sent from the server. (First tried OpenRouter managed: provisioned, but its prepaid credits were exhausted and `:free` models 404 — see Known limits. The Gemini connector rejects the OpenAI-compatible path `/v1beta/openai/*`, so the server speaks native Gemini when the gateway URL contains `/gateway/gemini/`.)
- [x] (done by parent, 2026-11-28 00:50 VN) Sprite **dct-agent** created (ID `sprite-048e646e-cba5-4d02-a620-29d178b8ef7b`, URL https://dct-agent-b625q.sprites.app, org slug `cao-tri-d`, `sprite login` as dotri29827@gmail.com). Still to do (parent's job): upload this repo, start the service, `sprite url update --auth public` for the demo, enable the OpenRouter connector + set `OPENROUTER_GATEWAY_URL`.

## What it does

| Endpoint | What it returns |
|---|---|
| `GET /` | Single-page dashboard (Vietnamese-first): BNB balance, StillAlive streak/best/freezes, signed-today, next check-in, watchlist table, today's status draft, chat box, connector status. |
| `GET /health` | `{ok, time, blockNumber, uptimeSec}` |
| `GET /api/status` | All live reads: BNB balance, StillAlive (`today()`, `hasSignedOn`, `isAliveToday`, `getStreak`, `getUserSummary` raw), watchlist `balanceOf`/`totalSupply`/`ownerOf`, today's activity + 130-char status draft. Cached 30 s (`?fresh=1` forces a refresh). |
| `GET /api/history` | Last 20 status snapshots (max 500 stored in `data/history.json`). |
| `GET /api/connected` | Calls `GET https://api.sprites.dev/v1/gateway/list`. Inside a Sprite it returns the gateway list; locally it honestly returns `{onSprite:false}` — never fakes a connector. |
| `POST /api/chat {message}` | With `LLM_GATEWAY_URL` set: forwards an OpenAI-compatible chat completion (model from `LLM_MODEL`, default `openai/gpt-4o-mini`) with the fresh `/api/status` JSON injected as context. Without it: a clearly-labelled **rule-based fallback** answer built from live status (`fallback:true`, "LLM connector not configured yet") — never pretending to be the LLM. |

### Watchlist (live `eth_call`, BSC chain 56)

Wallet: `0xf12eC6a5993f40bA60cf9b34701469692a893f8E`

- **WAR3 NFT** `0x1Aa9797cC762b838388566Daa45A56b1709F4Bbe` — user holds #1514 (tier 6 Infantry, verified live via `ownerOf`). Claimable 20,000 WW3 is a **historical** figure (verified 2026-11-13), not re-verified live.
- **OinkPigs OINK** `0x1a904Da7ebBE7708D79d52DB594A73EbB7d2875B` — #1341 staked in OinkMine: `ownerOf(1341)` live-verified as the OinkMine contract `0xACd1b9C8A83e5da956C9Cfc858B1fe69e8B64872`, so the wallet `balanceOf` is 0 *because it is staked*, not because it is gone.
- **TRUF** `0x7F1F10690163b3d6fDfCE7cf5Ede91b247a5Ef67`, **WW3** `0xf62628D99B28535ee593Ab5D6dFE7D914f5edca0` — balances live; both effectively unsellable (TRUF ~$20 liquidity, WW3 no verified DEX pool).
- **AGENT ID** `0x02A3aC26012cc7017F5cf4e4d481Ee243f9CcEB4` — user holds #2612 (verified live via `ownerOf`).
- **Agentic Pixels** `0xcb2Be11420eFbb51b19ADC76732550d5D40A3E5f` — user holds 0.

### StillAlive

Contract `0x2f4dE45A01c4C9240C16c789A0F6a7dA77CB5635`, 14-day run 26/11–09/12.
Streak on 27/11: current 2, best 2, freezes left 1. Badge tiers: best 7 → tier 1,
30 → tier 2, 100 → tier 3. Today's draft (max 130 chars) is built honestly:
if BscScan confirms no outgoing tx today, it says so; if BscScan is
unreachable/rate-limited, activity is `unverified` and no tx hash is claimed.
A proof hash is only shown when it came from a real transaction.

## Run locally

```bash
node server.js            # PORT=8080 by default
curl localhost:8080/health
curl localhost:8080/api/status
curl localhost:8080/api/connected
curl -X POST localhost:8080/api/chat -H 'Content-Type: application/json' \
  -d '{"message":"streak hôm nay thế nào?"}'
```

No `npm install` needed — Node stdlib only (`node >= 18`).

## Deploy to a Sprite (parent's job — do not run from here)

```bash
sprite create dct-agent   # already done by parent (sprite-048e646e…, https://dct-agent-b625q.sprites.app)
# upload this repo into the Sprite, then:
sprite-env services create dct-agent --cmd node --args server.js --http-port 8080
sprite url update --auth public
# In the Fly.io dashboard: Sprites → Connectors → add Gemini (BYOK, free-tier key
# from Google AI Studio), allow this Sprite (label dct-agent, endpoints
# /openai/chat/completions + /openai/models), then set on the Sprite:
#   LLM_GATEWAY_URL=https://api.sprites.dev/v1/gateway/gemini/<connection_id>/v1beta/models
#   LLM_MODEL=gemini-3-flash-preview
# (Legacy env names OPENROUTER_GATEWAY_URL / OPENROUTER_MODEL still work as fallback.)
```

## Connectors & env vars

| Name | Type | Used for | Env var |
|---|---|---|---|
| Gemini | Sprites BYOK connector (free-tier key) | LLM brain for `/api/chat`, native `generateContent` | `LLM_GATEWAY_URL` (= gateway `/v1beta/models` base), `LLM_MODEL` (`gemini-3-flash-preview`, verified working 2026-11-28) |
| OpenRouter | Sprites managed connector | Tried first — prepaid credits exhausted, `:free` models 404 | `OPENROUTER_GATEWAY_URL` (legacy fallback) |
| BSC public RPC | plain HTTPS (Custom API connector optional) | `eth_call` / `eth_getBalance` / `eth_blockNumber` | none — `https://bsc-dataseed1.binance.org` (fallbacks: dataseed2, publicnode) |
| BscScan txlist | plain HTTPS, no key | today's outgoing-tx check | none |

## Known limits

- `getUserSummary()` return shape is not verified — the API exposes its raw hex
  and generic uint256 words only, with no invented field names.
- WAR3 claimable WW3 (20,000) and OinkPigs staking are historical figures; no
  selector was available to re-verify them live, so they are labelled as such.
- BscScan txlist without an API key is Cloudflare-walled from this VM
  (verified 2026-11-28) and Etherscan V2 does not cover BSC on the free plan;
  when both fail, today's activity is reported `unverified` instead of
  guessed. `hasSignedOnToday=true` is itself live proof a sign tx went out
  today, and the draft reflects that without inventing a hash.
- `totalSupply` on some ERC-721 contracts may be unreadable — those fields
  return `null` with a reason instead of a fake number.
- The chat LLM only knows what `/api/status` says; it will say it does not
  know rather than invent a price, tx or balance.
- Gemini model notes (verified 2026-11-28 01:14 VN via the gateway):
  `gemini-2.5-flash` returns 404 "no longer available to new users" for a
  freshly created key; `gemini-3.8-flash` and `gemini-flash-latest` returned
  503 "high demand" at that moment; `gemini-3-flash-preview` answered
  correctly and is the configured model. If the configured model 503s, retry
  or switch `LLM_MODEL` to another `generateContent` model from `/v1beta/models`.
