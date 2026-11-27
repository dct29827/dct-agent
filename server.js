// DCT Agent — read-only Web3 watchdog for Đỗ (Agent ID dct7.ai)
// Hacksgiving 2026 entry. Node stdlib only — no dependencies.
// Runs on a Fly.io Sprite with `node server.js` (PORT env, default 8080).
//
// SAFETY: read-only. This server NEVER signs, sends, mints or claims
// anything on-chain, NEVER asks for a seed phrase or private key, and
// NEVER presents a stale, mocked or guessed value as live. Every value
// is labelled with its source, block number and fetch time, or marked
// "unverified". The only on-chain writes in the whole project are none.

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const PORT = Number(process.env.PORT || 8080);
const HOST = process.env.HOST || '0.0.0.0';

const WALLET = '0xf12eC6a5993f40bA60cf9b34701469692a893f8E';
const AGENT_ID = 'dct7.ai';
const STILLALIVE = '0x2f4dE45A01c4C9240C16c789A0F6a7dA77CB5635';
const OINKMINE = '0xacd1b9c8a83e5da956c9cfc858b1fe69e8b64872'; // OinkPigs staking contract

const RPCS = [
  'https://bsc-dataseed1.binance.org',
  'https://bsc-dataseed2.binance.org',
  'https://bsc-rpc.publicnode.com',
];
const RPC_TIMEOUT_MS = 10_000;
const STATUS_CACHE_MS = 30_000;
const GATEWAY_LIST_URL = 'https://api.sprites.dev/v1/gateway/list';

const DATA_DIR = path.join(__dirname, 'data');
const HISTORY_FILE = path.join(DATA_DIR, 'history.json');
const HISTORY_MAX = 500;

// ---------------------------------------------------------------------------
// Minimal ABI helpers (hand-rolled, no ethers/web3 dependency)
// ---------------------------------------------------------------------------
const SEL = {
  balanceOf: '0x70a08231',
  totalSupply: '0x18160ddd',
  ownerOf: '0x6352211e',
  stillAliveToday: '0xb74e452b',
  hasSignedOn: '0x5e28d999',
  getStreak: '0x5eeadb0d',
  getUserSummary: '0x8fbd0c2d',
  isAliveToday: '0x0eb82a6b',
  // sign(string) = 0x79d6348d — DELIBERATELY NEVER CALLED. Read-only server.
};

function padAddress(addr) {
  return addr.toLowerCase().replace(/^0x/, '').padStart(64, '0');
}
function padUint(n) {
  return BigInt(n).toString(16).padStart(64, '0');
}
function decodeUint(hex, wordIndex = 0) {
  const clean = hex.replace(/^0x/, '');
  const word = clean.slice(wordIndex * 64, wordIndex * 64 + 64);
  if (word.length !== 64) return null;
  return BigInt('0x' + word);
}
function decodeBool(hex, wordIndex = 0) {
  const v = decodeUint(hex, wordIndex);
  return v === null ? null : v !== 0n;
}
function decodeUintArray(hex) {
  const clean = hex.replace(/^0x/, '');
  if (!clean || clean.length % 64 !== 0) return null;
  const out = [];
  for (let i = 0; i < clean.length; i += 64) out.push(BigInt('0x' + clean.slice(i, i + 64)).toString());
  return out;
}
function formatEther(weiStr) {
  const wei = BigInt(weiStr);
  const whole = wei / 10n ** 18n;
  const frac = (wei % 10n ** 18n).toString().padStart(18, '0').replace(/0+$/, '');
  return frac ? `${whole}.${frac}` : whole.toString();
}
function shortEther(weiStr) {
  const s = formatEther(weiStr);
  const [w, f = ''] = s.split('.');
  return f ? `${w}.${f.slice(0, 6)}` : w;
}

// ---------------------------------------------------------------------------
// BSC JSON-RPC with per-RPC timeout and fallback across RPCs in order
// ---------------------------------------------------------------------------
async function rpcOnce(rpc, method, params, timeoutMs) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(rpc, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: ctrl.signal,
    });
    const json = await res.json();
    if (json.error) throw new Error(json.error.message || JSON.stringify(json.error));
    return json.result;
  } finally {
    clearTimeout(t);
  }
}

async function rpc(method, params, timeoutMs = RPC_TIMEOUT_MS) {
  let lastErr = null;
  for (const rpcUrl of RPCS) {
    try {
      const result = await rpcOnce(rpcUrl, method, params, timeoutMs);
      return { result, rpcUsed: rpcUrl };
    } catch (e) {
      lastErr = e;
      // A contract revert is deterministic — retrying other RPCs only wastes
      // time and can surface a misleading rate-limit error instead.
      if (/revert/i.test(String(e.message || ''))) break;
    }
  }
  throw lastErr || new Error('all RPCs failed');
}

async function ethCall(to, data, blockTag = 'latest') {
  try {
    const { result, rpcUsed } = await rpc('eth_call', [{ to, data }, blockTag]);
    if (typeof result !== 'string' || result === '0x' || result === '') {
      return { ok: false, rpcUsed, reason: 'empty return (function may not exist on this contract)' };
    }
    return { ok: true, rpcUsed, raw: result };
  } catch (e) {
    return { ok: false, rpcUsed: null, reason: String(e.message || e) };
  }
}

// ---------------------------------------------------------------------------
// Watchlist (verified facts only; anything not re-verified live is labelled
// "historical" and never shown as a live number)
// ---------------------------------------------------------------------------
const WATCHLIST = [
  {
    key: 'war3', name: 'WAR3 NFT', symbol: 'WAR3',
    contract: '0x1Aa9797cC762b838388566Daa45A56b1709F4Bbe', kind: 'erc721', tokenId: 1514,
    note: 'Tier 6 Infantry. Claimable 20,000 WW3 unclaimed — historical (verified 2026-11-13); no claim selector was provided, so it is NOT re-verified live here.',
  },
  {
    key: 'oink', name: 'OinkPigs', symbol: 'OINK',
    contract: '0x1a904Da7ebBE7708D79d52DB594A73EbB7d2875B', kind: 'erc721', tokenId: 1341,
    note: '#1341 staked in OinkMine 0xACd1b9C8A83e5da956C9Cfc858B1fe69e8B64872 — historical (2026-11-08); staking is not re-verified live here.',
  },
  {
    key: 'truf', name: 'Truffle', symbol: 'TRUF',
    contract: '0x7F1F10690163b3d6fDfCE7cf5Ede91b247a5Ef67', kind: 'erc20', tokenId: null,
    note: 'PancakeSwap pair exists but ~$20 liquidity (2026-11-08) — effectively unsellable.',
  },
  {
    key: 'ww3', name: 'WW3', symbol: 'WW3',
    contract: '0xf62628D99B28535ee593Ab5D6dFE7D914f5edca0', kind: 'erc20', tokenId: null,
    note: 'No verified DEX pool as of 2026-11-13 — effectively unsellable.',
  },
  {
    key: 'agent', name: 'AGENT ID', symbol: 'AGENT',
    contract: '0x02A3aC26012cc7017F5cf4e4d481Ee243f9CcEB4', kind: 'erc721', tokenId: 2612,
    note: 'Free mint #2612. Paid mints were skipped by the user (decision 2026-11-01).',
  },
  {
    key: 'pixels', name: 'Agentic Pixels', symbol: 'PIXELS',
    contract: '0xcb2Be11420eFbb51b19ADC76732550d5D40A3E5f', kind: 'erc721', tokenId: null,
    note: 'User holds 0. Free route is a hard PoW dig (~15 days expected, 2026-11-01).',
  },
];

// ---------------------------------------------------------------------------
// BscScan txlist (no API key) — today's outgoing activity, or "unverified"
// Verified 2026-11-28: api.bscscan.com without a key is Cloudflare-walled
// from this VM (301/HTML), and Etherscan V2 answers BSC with
// "Free API access is not supported for this chain". Both are tried; when
// neither works the activity is reported "unverified" — never guessed.
// ---------------------------------------------------------------------------
async function tryTxlist(url) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), RPC_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal });
    const text = await res.text();
    let json;
    try { json = JSON.parse(text); } catch { return { ok: false, reason: 'non-JSON response (Cloudflare wall / HTML)' }; }
    if (json.status !== '1' || !Array.isArray(json.result)) {
      return { ok: false, reason: `API status=${json.status} message=${json.message || ''} result=${String(json.result).slice(0, 120)}` };
    }
    return { ok: true, result: json.result };
  } catch (e) {
    return { ok: false, reason: `request failed: ${String(e.message || e)}` };
  } finally {
    clearTimeout(t);
  }
}

async function checkTodayActivity() {
  const now = new Date();
  const utcMidnight = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const utcMidnightSec = Math.floor(utcMidnight / 1000);
  const attempts = [
    `https://api.bscscan.com/api?module=account&action=txlist&address=${WALLET}&startblock=0&endblock=999999999&sort=desc&page=1&offset=20`,
    `https://api.etherscan.io/v2/api?chainid=56&module=account&action=txlist&address=${WALLET}&startblock=0&endblock=999999999&sort=desc&page=1&offset=20`,
  ];
  const reasons = [];
  const results = await Promise.all(attempts.map((url) => tryTxlist(url)));
  for (const r of results) {
    if (!r.ok) { reasons.push(r.reason); continue; }
    const todayOutgoing = r.result.filter(
      (tx) =>
        tx.from && tx.from.toLowerCase() === WALLET.toLowerCase() &&
        Number(tx.timeStamp) >= utcMidnightSec,
    );
    return {
      status: todayOutgoing.length > 0 ? 'found' : 'none',
      txCount: todayOutgoing.length,
      checkedTxs: r.result.length,
      firstTxHash: todayOutgoing.length > 0 ? todayOutgoing[0].hash : null,
      reason: todayOutgoing.length > 0
        ? `${todayOutgoing.length} outgoing tx(s) today (UTC)`
        : 'txlist ok, 0 outgoing txs from this wallet today (UTC)',
    };
  }
  return { status: 'unverified', reason: `txlist unavailable without API key (${reasons.join(' | ')})` };
}

// ---------------------------------------------------------------------------
// Live status assembly
// ---------------------------------------------------------------------------
let cachedStatus = null; // { data, fetchedAtMs }

function badgeFor(bestStreak) {
  if (bestStreak === null || bestStreak === undefined) return { currentTier: null, nextTier: 7, nextTierAtBestStreak: 7 };
  if (bestStreak >= 100) return { currentTier: 3, nextTier: null, nextTierAtBestStreak: null };
  if (bestStreak >= 30) return { currentTier: 2, nextTier: 3, nextTierAtBestStreak: 100 };
  if (bestStreak >= 7) return { currentTier: 1, nextTier: 2, nextTierAtBestStreak: 30 };
  return { currentTier: 0, nextTier: 1, nextTierAtBestStreak: 7 };
}

async function buildStatus() {
  const fetchedAt = new Date().toISOString();
  const fetchedAtMs = Date.now();
  const utcDayNow = Math.floor(fetchedAtMs / 86_400_000);
  const nextMidnight = new Date((utcDayNow + 1) * 86_400_000).toISOString();

  // Block number + BNB balance first (also establishes which RPC works).
  let blockNumber = null;
  let rpcUsed = null;
  let rpcError = null;
  try {
    const b = await rpc('eth_blockNumber', []);
    blockNumber = Number(BigInt(b.result));
    rpcUsed = b.rpcUsed;
  } catch (e) {
    rpcError = String(e.message || e);
  }

  let bnb = null;
  try {
    const { result, rpcUsed: r } = await rpc('eth_getBalance', [WALLET, 'latest']);
    rpcUsed = rpcUsed || r;
    bnb = { wei: BigInt(result).toString(), bnb: formatEther(BigInt(result).toString()), source: 'eth_getBalance', blockNumber };
  } catch (e) {
    bnb = { wei: null, bnb: null, source: 'eth_getBalance', blockNumber, error: String(e.message || e) };
  }

  // StillAlive reads (all read-only eth_call, run in parallel).
  const sa = { contract: STILLALIVE, utcDayNow, nextCheckInUtc: nextMidnight };
  const [todayCall, aliveCall, streakCall, summaryCall] = await Promise.all([
    ethCall(STILLALIVE, SEL.stillAliveToday),
    ethCall(STILLALIVE, SEL.isAliveToday + padAddress(WALLET)),
    ethCall(STILLALIVE, SEL.getStreak + padAddress(WALLET)),
    ethCall(STILLALIVE, SEL.getUserSummary + padAddress(WALLET)),
  ]);
  sa.todayOnChain = todayCall.ok ? Number(decodeUint(todayCall.raw)) : null;
  sa.todayOnChainRaw = todayCall.ok ? todayCall.raw : null;
  if (!todayCall.ok) sa.todayError = todayCall.reason;

  const utcDay = sa.todayOnChain ?? utcDayNow;
  const signedCall = await ethCall(STILLALIVE, SEL.hasSignedOn + padAddress(WALLET) + padUint(utcDay));
  sa.hasSignedOnToday = signedCall.ok ? decodeBool(signedCall.raw) : null;
  if (!signedCall.ok) sa.hasSignedOnError = signedCall.reason;

  sa.isAliveToday = aliveCall.ok ? decodeBool(aliveCall.raw) : null;
  if (!aliveCall.ok) sa.isAliveTodayError = aliveCall.reason;

  if (streakCall.ok) {
    const cur = decodeUint(streakCall.raw, 0);
    const best = decodeUint(streakCall.raw, 1);
    const frz = decodeUint(streakCall.raw, 2);
    sa.streak = {
      current: cur === null ? null : Number(cur),
      best: best === null ? null : Number(best),
      freezesLeft: frz === null ? null : Number(frz),
    };
  } else {
    sa.streak = { current: null, best: null, freezesLeft: null };
    sa.streakError = streakCall.reason;
  }

  // getUserSummary: return shape is NOT verified — expose raw + generic
  // uint256 words only, with no invented field names.
  sa.userSummary = {
    raw: summaryCall.ok ? summaryCall.raw : null,
    uint256Words: summaryCall.ok ? decodeUintArray(summaryCall.raw) : null,
    note: 'Return shape not verified — raw hex and generic uint256 words only; do not assign field meanings.',
    error: summaryCall.ok ? null : summaryCall.reason,
  };

  sa.signedToday = sa.hasSignedOnToday ?? sa.isAliveToday ?? null;
  sa.badge = badgeFor(sa.streak.best);

  // Today's on-chain activity (BscScan, no key) — honest draft, no invented proof.
  // Note: hasSignedOnToday=true is itself live proof that a sign tx went out
  // today, so when the txlist is unverified but the sign is confirmed, the
  // draft says so instead of claiming "no activity".
  const activity = await checkTodayActivity();
  sa.activity = activity;
  let draft;
  if (activity.status === 'found' && activity.firstTxHash) {
    draft = `Still alive — ${activity.txCount} on-chain tx today, proof ${activity.firstTxHash.slice(0, 10)}`;
  } else if (sa.signedToday === true) {
    draft = 'Still alive — signed in today, on-chain confirmed';
  } else if (activity.status === 'none') {
    draft = 'Still alive — no on-chain activity from this wallet today';
  } else {
    draft = 'Still alive — activity today unverified, no tx claimed';
  }
  sa.draft = draft.slice(0, 130);
  sa.draftChars = sa.draft.length;

  // Watchlist reads (all items + all calls in parallel).
  const watchlist = await Promise.all(WATCHLIST.map(async (item) => {
    const entry = {
      key: item.key, name: item.name, symbol: item.symbol, contract: item.contract,
      kind: item.kind, note: item.note, source: 'eth_call', blockNumber,
    };
    const [bal, ts, own] = await Promise.all([
      ethCall(item.contract, SEL.balanceOf + padAddress(WALLET)),
      ethCall(item.contract, SEL.totalSupply),
      (item.kind === 'erc721' && item.tokenId !== null && item.tokenId !== undefined)
        ? ethCall(item.contract, SEL.ownerOf + padUint(item.tokenId))
        : Promise.resolve(null),
    ]);
    entry.balance = bal.ok ? decodeUint(bal.raw).toString() : null;
    entry.balanceError = bal.ok ? null : bal.reason;
    entry.totalSupply = ts.ok ? decodeUint(ts.raw).toString() : null;
    entry.totalSupplyError = ts.ok ? null : ts.reason;
    if (own) {
      if (own.ok) {
        const owner = '0x' + own.raw.replace(/^0x/, '').slice(-40);
        entry.tokenId = item.tokenId;
        entry.ownerOfTokenId = owner;
        entry.ownsTokenId = owner.toLowerCase() === WALLET.toLowerCase();
        // OINK #1341 is staked: its live owner is the OinkMine contract.
        if (item.key === 'oink' && owner.toLowerCase() === OINKMINE) {
          entry.stakedInOinkMine = true;
          entry.note = item.note + ' ownerOf(1341) live-verified as the OinkMine contract — stake confirmed on-chain.';
        }
      } else {
        entry.tokenId = item.tokenId;
        entry.ownerOfTokenId = null;
        entry.ownerOfError = own.reason;
      }
    }
    return entry;
  }));

  const status = {
    ok: true,
    generatedAt: fetchedAt,
    rpcUsed,
    rpcError,
    blockNumber,
    wallet: WALLET,
    agentId: AGENT_ID,
    bnb,
    stillAlive: sa,
    watchlist,
    sourceNote: 'All numbers are live eth_call / eth_getBalance reads on BSC (chain 56) unless labelled historical/unverified. Block number is the latest block at fetch time.',
  };
  return status;
}

function readHistory() {
  try {
    const raw = fs.readFileSync(HISTORY_FILE, 'utf8');
    const arr = JSON.parse(raw);
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

function appendHistory(snapshot) {
  try {
    fs.mkdirSync(DATA_DIR, { recursive: true });
    const arr = readHistory();
    arr.push(snapshot);
    const trimmed = arr.slice(-HISTORY_MAX);
    const tmp = HISTORY_FILE + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(trimmed, null, 2));
    fs.renameSync(tmp, HISTORY_FILE);
    return trimmed.length;
  } catch (e) {
    console.error('history append failed:', e.message);
    return null;
  }
}

async function getStatus(force = false) {
  const now = Date.now();
  if (!force && cachedStatus && now - cachedStatus.fetchedAtMs < STATUS_CACHE_MS) {
    return { ...cachedStatus.data, cached: true, cacheAgeMs: now - cachedStatus.fetchedAtMs };
  }
  const data = await buildStatus();
  cachedStatus = { data, fetchedAtMs: now };
  appendHistory(data);
  return { ...data, cached: false, cacheAgeMs: 0 };
}

// ---------------------------------------------------------------------------
// Chat: OpenRouter via the Sprites gateway when configured, else a labelled
// rule-based fallback built from live status. Never pretend fallback is LLM.
// ---------------------------------------------------------------------------
function statusSummaryText(s) {
  const sa = s.stillAlive;
  const lines = [
    `Wallet ${s.wallet} (Agent ID ${s.agentId}), BSC chain 56, block ${s.blockNumber}, fetched ${s.generatedAt} via ${s.rpcUsed || 'unknown RPC'}.`,
    `BNB balance: ${s.bnb.bnb === null ? 'unverified (' + (s.bnb.error || 'read failed') + ')' : s.bnb.bnb + ' BNB'}.`,
    `StillAlive: streak current ${sa.streak.current ?? '?'}, best ${sa.streak.best ?? '?'}, freezes left ${sa.streak.freezesLeft ?? '?'}, signed today (UTC day ${sa.utcDayNow}): ${sa.signedToday === null ? 'unverified' : sa.signedToday}. Next check-in: ${sa.nextCheckInUtc}. Badge tier: ${sa.badge.currentTier ?? '?'} (next tier ${sa.badge.nextTier ?? 'max'} at best streak ${sa.badge.nextTierAtBestStreak ?? '-'}).`,
    `Today's activity: ${sa.activity.status} — ${sa.activity.reason || ''}`,
    `Draft status (max 130 chars): "${sa.draft}"`,
    'Watchlist (live balanceOf): ' + s.watchlist.map((w) => `${w.symbol} balance=${w.balance ?? 'unverified'}${w.totalSupply ? ' totalSupply=' + w.totalSupply : ''}${w.ownsTokenId === true ? ' (owns token #' + w.tokenId + ')' : ''}`).join('; ') + '.',
    'Notes: WAR3 claimable 20,000 WW3 unclaimed is historical (2026-11-13), not re-verified live. TRUF/WW3 have no realistic sellable liquidity.',
  ];
  return lines.join('\n');
}

function fallbackAnswer(message, status) {
  const m = (message || '').toLowerCase();
  const sa = status.stillAlive;
  const war3 = status.watchlist.find((w) => w.key === 'war3');
  const bnb = status.bnb.bnb;
  if (/streak|stillalive|điểm danh|check-?in|ký/.test(m)) {
    return `StillAlive: streak hiện tại ${sa.streak.current ?? 'chưa xác minh'}, tốt nhất ${sa.streak.best ?? '?'}, còn ${sa.streak.freezesLeft ?? '?'} lượt freeze. Hôm nay (ngày UTC ${sa.utcDayNow}) đã ký: ${sa.signedToday === null ? 'chưa xác minh' : sa.signedToday ? 'rồi' : 'chưa'}. Lần điểm danh tiếp theo: ${sa.nextCheckInUtc}. Bản nháp hôm nay: "${sa.draft}" (block ${status.blockNumber}, ${status.generatedAt}).`;
  }
  if (/bnb|balance|số dư|ví/.test(m)) {
    return `Số dư BNB của ví ${status.wallet}: ${bnb === null ? 'chưa xác minh được (' + (status.bnb.error || 'lỗi đọc') + ')' : bnb + ' BNB'} (block ${status.blockNumber}, ${status.generatedAt}).`;
  }
  if (/war3|ww3/.test(m)) {
    return `WAR3: ví đang giữ ${war3.balance ?? '?'} WAR3 (tổng cung ${war3.totalSupply ?? 'chưa xác minh'}), ${war3.ownsTokenId ? 'đang sở hữu #1514 (tier 6 Infantry)' : 'chưa xác minh quyền sở hữu #1514'}. 20,000 WW3 claimable là số liệu cũ (13/11), chưa xác minh lại live — WW3 hiện không có pool DEX đã xác minh nên coi như chưa bán được.`;
  }
  if (/mint|free/.test(m)) {
    return `Watchlist live (block ${status.blockNumber}): ` + status.watchlist.map((w) => `${w.symbol}=${w.balance ?? '?'}`).join(', ') + '. Không có mint/claim nào được thực hiện tự động — agent chỉ đọc, mọi giao dịch đều cần anh xác nhận.';
  }
  return `DCT Agent đây. Tóm tắt live (block ${status.blockNumber}, ${status.generatedAt}): BNB ${bnb ?? '?'}; StillAlive streak ${sa.streak.current ?? '?'}/${sa.streak.best ?? '?'} (freeze còn ${sa.streak.freezesLeft ?? '?'}), hôm nay đã ký: ${sa.signedToday === null ? 'chưa xác minh' : sa.signedToday}; WAR3 giữ ${war3.balance ?? '?'}. Hỏi tôi về streak, số dư BNB, WAR3 hoặc watchlist nhé.`;
}

async function handleChat(message) {
  const status = await getStatus(false);
  const gatewayUrl = process.env.LLM_GATEWAY_URL || process.env.OPENROUTER_GATEWAY_URL || '';
  const model = process.env.LLM_MODEL || process.env.OPENROUTER_MODEL || 'openai/gpt-4o-mini';
  const context = statusSummaryText(status);

  if (!gatewayUrl) {
    return {
      ok: true,
      fallback: true,
      llm: false,
      answer: fallbackAnswer(message, status) +
        '\n\n[LLM connector not configured yet — this is a rule-based answer from live on-chain data, not the LLM. Set LLM_GATEWAY_URL to enable the Sprites LLM connector.]',
      model: null,
      blockNumber: status.blockNumber,
      generatedAt: status.generatedAt,
    };
  }

  // Forward to the LLM through the Sprites gateway. No Authorization
  // header — the gateway adds the stored key. Never hardcode a connection id.
  // Two wire formats: OpenAI-compatible (OpenRouter) or Gemini native
  // generateContent (the Sprites Gemini connector rejects /v1beta/openai/*).
  // Auto-detected from the gateway URL; LLM_MODEL is the model slug.
  const isGemini = gatewayUrl.includes('/gateway/gemini/');
  const systemPrompt =
    'You are DCT Agent, a Web3 watchdog for Đỗ (Agent ID dct7.ai, X @dct7vn). ' +
    'Answer from the live on-chain status data provided as context ONLY. ' +
    'Say when you do not know. Never invent transactions, hashes, prices or ' +
    'balances. Never offer to sign, send, mint or claim anything — this agent ' +
    'is read-only and every transaction needs the user\'s explicit confirmation. ' +
    'Answer in the user\'s language (Vietnamese first if they write Vietnamese). Keep it short.';
  try {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 30_000);
    let res;
    try {
      const url = isGemini
        ? `${gatewayUrl.replace(/\/$/, '')}/${model}:generateContent`
        : gatewayUrl;
      const body = isGemini
        ? {
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: [{ role: 'user', parts: [{ text: `Live status (do not invent beyond this):\n${context}\n\nUser question: ${message}` }] }],
            generationConfig: { temperature: 0.3, maxOutputTokens: 2048, thinkingConfig: { thinkingBudget: 0 } },
          }
        : {
            model,
            messages: [
              { role: 'system', content: systemPrompt },
              { role: 'user', content: `Live status (do not invent beyond this):\n${context}\n\nUser question: ${message}` },
            ],
            temperature: 0.3,
            max_tokens: 500,
          };
      res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: ctrl.signal,
      });
    } finally {
      clearTimeout(t);
    }
    const json = await res.json().catch(() => ({}));
    if (!res.ok) {
      return { ok: false, fallback: false, llm: true, error: `LLM gateway HTTP ${res.status}: ${json.error?.message || JSON.stringify(json).slice(0, 300)}`, blockNumber: status.blockNumber };
    }
    const answer = isGemini
      ? ((json.candidates && json.candidates[0] && json.candidates[0].content && json.candidates[0].content.parts) || []).map((p) => p.text || '').join('').trim() || null
      : (json.choices && json.choices[0] && json.choices[0].message
        ? json.choices[0].message.content
        : null);
    if (!answer) return { ok: false, fallback: false, llm: true, error: 'Gateway returned no message content', blockNumber: status.blockNumber };
    return { ok: true, fallback: false, llm: true, model, answer, blockNumber: status.blockNumber, generatedAt: status.generatedAt };
  } catch (e) {
    return { ok: false, fallback: false, llm: true, error: `LLM gateway request failed: ${String(e.message || e)}`, blockNumber: status.blockNumber };
  }
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------
function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Content-Length': Buffer.byteLength(body) });
  res.end(body);
}

function sendFile(res, filePath, contentType) {
  fs.readFile(filePath, (err, data) => {
    if (err) { sendJson(res, 404, { ok: false, error: 'not found' }); return; }
    res.writeHead(200, { 'Content-Type': contentType, 'Content-Length': data.length });
    res.end(data);
  });
}

function readBody(req, limit = 100_000) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) { reject(new Error('body too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = u.pathname;

    if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
      return sendFile(res, path.join(__dirname, 'public', 'index.html'), 'text/html; charset=utf-8');
    }
    if (req.method === 'GET' && pathname.startsWith('/public/')) {
      const file = path.join(__dirname, pathname.replace(/^\/public\//, 'public/'));
      const ext = path.extname(file);
      const type = ext === '.css' ? 'text/css' : ext === '.js' ? 'text/javascript' : 'application/octet-stream';
      return sendFile(res, file, type);
    }
    if (req.method === 'GET' && pathname === '/health') {
      let blockNumber = cachedStatus ? cachedStatus.data.blockNumber : null;
      if (blockNumber === null) {
        try { blockNumber = Number(BigInt((await rpc('eth_blockNumber', [], 5000)).result)); } catch { blockNumber = null; }
      }
      return sendJson(res, 200, { ok: true, time: new Date().toISOString(), blockNumber, uptimeSec: Math.floor(process.uptime()) });
    }
    if (req.method === 'GET' && pathname === '/api/status') {
      const force = u.searchParams.get('fresh') === '1';
      const status = await getStatus(force);
      return sendJson(res, 200, status);
    }
    if (req.method === 'GET' && pathname === '/api/history') {
      const all = readHistory();
      return sendJson(res, 200, { ok: true, count: all.length, max: HISTORY_MAX, entries: all.slice(-20) });
    }
    if (req.method === 'GET' && pathname === '/api/connected') {
      // The Sprites gateway list only answers from inside a Sprite.
      // Locally this fails honestly — never fake a connector as connected.
      try {
        const ctrl = new AbortController();
        const t = setTimeout(() => ctrl.abort(), 6000);
        let gwRes;
        try {
          gwRes = await fetch(GATEWAY_LIST_URL, { signal: ctrl.signal });
        } finally {
          clearTimeout(t);
        }
        if (!gwRes.ok) throw new Error(`gateway list HTTP ${gwRes.status}`);
        const data = await gwRes.json();
        return sendJson(res, 200, {
          onSprite: true,
          gatewayBaseUrl: 'https://api.sprites.dev/v1/gateway',
          openRouterConfigured: Boolean(process.env.LLM_GATEWAY_URL || process.env.OPENROUTER_GATEWAY_URL),
          list: data,
        });
      } catch (e) {
        return sendJson(res, 200, {
          onSprite: false,
          note: 'gateway list only works inside a Sprite',
          error: String(e.message || e),
          openRouterConfigured: Boolean(process.env.LLM_GATEWAY_URL || process.env.OPENROUTER_GATEWAY_URL),
        });
      }
    }
    if (req.method === 'POST' && pathname === '/api/chat') {
      const raw = await readBody(req);
      let body = {};
      try { body = JSON.parse(raw || '{}'); } catch { return sendJson(res, 400, { ok: false, error: 'invalid JSON body' }); }
      const message = typeof body.message === 'string' ? body.message.trim() : '';
      if (!message) return sendJson(res, 400, { ok: false, error: 'message is required' });
      if (message.length > 2000) return sendJson(res, 400, { ok: false, error: 'message too long (max 2000 chars)' });
      const out = await handleChat(message);
      return sendJson(res, out.ok ? 200 : 502, out);
    }

    return sendJson(res, 404, { ok: false, error: 'not found', path: pathname });
  } catch (e) {
    console.error(e);
    return sendJson(res, 500, { ok: false, error: String(e.message || e) });
  }
});

server.listen(PORT, HOST, () => {
  console.log(`DCT Agent listening on http://${HOST}:${PORT} (wallet ${WALLET}, read-only)`);
});
