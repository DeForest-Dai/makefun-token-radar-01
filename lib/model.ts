// Token Radar v3 model: a two-stage price for a token that does not exist yet.
//
// Stage one, launch value: what the market pays for a token like this one. On the
// snapshot's own live-token protocols (market cap at least $1M, any TVL) we
// fit ln(market cap) on ln(TVL) plus a category effect per category, ridge-shrunk so
// thin categories borrow the global curve instead of shouting. The market prices size
// sub-linearly (value grows like TVL to a power well under 1), so a flat multiple of
// TVL overstates every large protocol; the fitted curve does not.
//
// Stage two, token odds: the chance a protocol like this one records a token at all,
// a logistic fit over all 758 protocols on token-less age, size, seven-day growth and
// the category's own launch share. Implied value = launch value x token odds: a
// protocol the peers' record says rarely launches is worth less today, however big.
//
// Every term earns its place out of sample or is dropped: the value model is chosen by
// leave-one-out miss over four variants, the odds model by 10-fold Brier over the full
// set and each one-term deletion, and the page prints both tables. Intervals come from
// 200 bootstrap refits of the value model (seeded, so two runs write the same bytes).
// No protocol name is ever special-cased: one pipeline scores every row.

/** One protocol record from the sealed snapshot (its ten fields). */
export interface SnapshotProtocol {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
}

/** The sealed snapshot document. */
export interface Snapshot {
  as_of: string;
  source: string;
  floor_usd: number;
  protocols: SnapshotProtocol[];
  watchlist: string[];
}

/** The farm verdict's economics for one row, at the stated assumptions. */
export interface FarmVerdict {
  verdict: 'Farm' | 'Marginal' | 'Skip';
  deposit_usd: number;
  drop_share: number;
  weeks: number;
  gross_usd: number;
  fees_usd: number;
  opportunity_usd: number;
  net_usd: number;
  per_hour_usd: number;
  exit_tvl_usd: number | null;
}

/** One row of board.json. */
export interface BoardRow {
  rank: number;
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  change_7d: number | null;
  mcap_usd: number | null;
  listed_at: string | null;
  gecko_id: string | null;
  symbol: string | null;
  token_status: 'pre-token';
  age_days: number | null;
  on_watchlist: boolean;
  off_list: boolean;
  launch_value_usd: number;
  token_odds: number;
  parent_discount: number | null;
  implied_value_usd: number;
  p25_usd: number;
  p75_usd: number;
  rank_lo: number;
  rank_hi: number;
  model: {
    launch_formula: string;
    category_effect: number;
    odds_features: { age_years: number; ln_tvl: number; growth_pct: number; category_launch_share: number };
  };
  farm_verdict: FarmVerdict;
  farm_steps: string[];
}

/** A live-token protocol, shown with the market's own value. */
export interface LiveRow {
  slug: string;
  name: string;
  category: string | null;
  chains: string[];
  tvl_usd: number;
  mcap_usd: number | null;
  change_7d: number | null;
  mcap_tvl: number | null;
}

/** One fitted variant's out-of-sample score, for the validation tables. */
export interface VariantScore {
  name: string;
  terms: string;
  score: number;
  chosen: boolean;
}

/** Everything the dashboard renders, from the snapshot. Rows are compact arrays:
 *  [slug, name, catIdx, chainIdxs, tvl, chg7d, ageDays, flags, odds, discount,
 *   implied, p25, p75, rankLo, rankHi, verdict]
 *  with flags bit 1 = watchlist, bit 2 = off-list; verdict 0 Farm, 1 Marginal, 2 Skip.
 *  The page recomputes launch value, odds, implied and the farm economics from the
 *  fit/odds/assumptions below and checks them against the stored values. */
export interface RadarData {
  as_of: string;
  source: string;
  floor_usd: number;
  model_version: string;
  formula: string;
  fit: {
    sample_n: number;
    variant: string;
    intercept: number;
    slope: number;
    lambda: number;
    extra: { term: string; coef: number } | null;
    sigma: number;
    age_fill: number;
  };
  /** Category dictionary: [name, fitted effect, live-sample n, launch share]. */
  cats: [string, number, number, number][];
  chains: string[];
  odds: {
    base_rate: number;
    terms: string[];
    beta: number[];
    means: number[];
    sds: number[];
    age_fill: number;
  };
  validation: {
    value_variants: VariantScore[];
    value_loo_miss: number;
    value_walkforward_miss: number;
    value_baselines: { name: string; miss: number }[];
    interval_coverage: number;
    interval_coverage_80: number;
    odds_variants: VariantScore[];
    odds_brier: number;
    odds_base_brier: number;
    odds_cv_brier: number;
  };
  ledger: { group: string; count: number; note: string }[];
  farm_assumptions: { drop_share: number; tbill_rate: number; farm_per_hour: number };
  watchlist_size: number;
  board_size: number;
  early_size: number;
  off_list_size: number;
  live_size: number;
  checksum: string;
  rows: unknown[];
  /** Live rows: [slug, name, catIdx, chainIdxs, tvl, mcap, chg7d]. */
  live: unknown[];
  /** Live-sample scatter points: [tvl, mcap, catIdx, slug, name]. */
  scatter: unknown[];
}

/** Why a snapshot is not one this model can score. */
export class SnapshotError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SnapshotError';
  }
}

const DAY_MS = 86_400_000;
export const MODEL_VERSION = 'radar-two-stage-3';
export const FORMULA =
  'impliedValue = launchValue x launchOdds. Launch value: exp(a + b x ln TVL + category effect), fitted by ridge regression on the snapshot\'s live tokens (market cap at least $1M, any TVL). Token odds: a logistic fit over all 758 protocols; candidate terms (token-less age, size, 7-day growth, the category\'s launch share) are kept only if they earn their place in 10-fold Brier with category shares refit inside every fold. Off-list protocols above the floor carry a stated parent discount.';

/** A finite number, else the fallback. */
function finite(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback;
}

const round4 = (n: number): number => Math.round(n * 1e4) / 1e4;
const round2 = (n: number): number => Math.round(n * 100) / 100;

/** Whole days from listed_at to as_of, clamped at zero; null when either date is missing or bad. */
export function ageDays(asOf: string, listedAt: string | null): number | null {
  if (listedAt === null) return null;
  const a = Date.parse(`${asOf}T00:00:00Z`);
  const b = Date.parse(`${listedAt}T00:00:00Z`);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return null;
  return Math.max(0, Math.floor((a - b) / DAY_MS));
}

/** The median of a non-empty list. */
function median(values: number[]): number {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
}

/** The q-quantile (0..1) of a list, linear interpolation. */
function quantile(values: number[], q: number): number {
  const sorted = [...values].sort((x, y) => x - y);
  if (sorted.length === 0) return 0;
  const pos = q * (sorted.length - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(sorted.length - 1, lo + 1);
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (pos - lo);
}

/** mulberry32: a small deterministic PRNG, so bootstrap refits write the same bytes twice. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Solve A x = b (A square) by Gaussian elimination with partial pivoting; null if singular. */
function solveLinear(A: number[][], b: number[]): number[] | null {
  const n = b.length;
  const M = A.map((row, i) => [...row, b[i]!]);
  for (let col = 0; col < n; col++) {
    let pivot = col;
    for (let r = col + 1; r < n; r++) if (Math.abs(M[r]![col]!) > Math.abs(M[pivot]![col]!)) pivot = r;
    if (Math.abs(M[pivot]![col]!) < 1e-12) return null;
    if (pivot !== col) [M[col], M[pivot]] = [M[pivot]!, M[col]!];
    const d = M[col]![col]!;
    for (let r = 0; r < n; r++) {
      if (r === col) continue;
      const f = M[r]![col]! / d;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) M[r]![c]! -= f * M[col]![c]!;
    }
  }
  return M.map((row, i) => row[n]! / row[i]!);
}

/**
 * Ridge regression by the normal equations: minimize ||y - Xb||^2 + lambda * sum(w_j b_j^2).
 * penalty[j] is w_j (0 leaves a coefficient unshrunk). Returns b, or null if singular.
 */
function ridgeFit(X: number[][], y: number[], lambda: number, penalty: number[]): number[] | null {
  const p = X[0]!.length;
  const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const v: number[] = new Array<number>(p).fill(0);
  for (let i = 0; i < X.length; i++) {
    const row = X[i]!;
    for (let j = 0; j < p; j++) {
      v[j]! += row[j]! * y[i]!;
      for (let k = 0; k < p; k++) A[j]![k]! += row[j]! * row[k]!;
    }
  }
  for (let j = 0; j < p; j++) A[j]![j]! += lambda * penalty[j]!;
  return solveLinear(A, v);
}

/** Dot product. */
function dot(a: number[], b: number[]): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i]! * b[i]!;
  return s;
}

/** The logistic function, overflow-safe. */
function sigmoid(z: number): number {
  if (z >= 0) return 1 / (1 + Math.exp(-z));
  const e = Math.exp(z);
  return e / (1 + e);
}

/**
 * Logistic regression by IRLS (Newton steps on the penalized log-likelihood), a fixed
 * number of iterations so two runs agree byte for byte. X rows carry the intercept at
 * index 0; penalty applies to every other coefficient. Returns the coefficients.
 */
function logitFit(X: number[][], y: number[], lambda: number, iters: number): number[] {
  const p = X[0]!.length;
  let beta: number[] = new Array<number>(p).fill(0);
  for (let iter = 0; iter < iters; iter++) {
    const A: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
    const g: number[] = new Array<number>(p).fill(0);
    for (let i = 0; i < X.length; i++) {
      const row = X[i]!;
      const mu = sigmoid(dot(row, beta));
      const w = Math.max(mu * (1 - mu), 1e-9);
      const r = y[i]! - mu;
      for (let j = 0; j < p; j++) {
        g[j]! += row[j]! * r;
        for (let k = 0; k < p; k++) A[j]![k]! += row[j]! * row[k]! * w;
      }
    }
    for (let j = 1; j < p; j++) {
      A[j]![j]! += lambda;
      g[j]! -= lambda * beta[j]!;
    }
    const step = solveLinear(A, g);
    if (step === null) break;
    beta = beta.map((b, j) => b + step[j]!);
  }
  return beta;
}

/** Typical miss as a x factor: exp(median |ln(pred/actual)|). 1 is perfect. */
function missFactor(pred: number[], actual: number[]): number {
  const errs: number[] = [];
  for (let i = 0; i < pred.length; i++) {
    if (pred[i]! > 0 && actual[i]! > 0) errs.push(Math.abs(Math.log(pred[i]! / actual[i]!)));
  }
  return errs.length === 0 ? 0 : Math.exp(median(errs));
}

/** Brier score of probabilities against 0/1 outcomes (lower is better). */
function brierScore(p: number[], y: number[]): number {
  let s = 0;
  for (let i = 0; i < p.length; i++) s += (p[i]! - y[i]!) ** 2;
  return p.length === 0 ? 0 : s / p.length;
}

/** Whether a protocol records no token at all. */
export function isPreToken(p: SnapshotProtocol): boolean {
  return p.mcap_usd === null && p.gecko_id === null && p.symbol === null;
}

/** DefiLlama's version-marker rule: a name ending in a release is a pool of another protocol. */
const VERSIONED = /\s(V\d+(\.\d+)?|v\d+(\.\d+)?|\d+\.\d+)$/;

/** Categories the house rule treats as products of a token that already trades, not launches of their own. */
const PRODUCT_CATEGORIES = new Set(['CEX', 'Bridge', 'Canonical Bridge', 'Liquid Staking', 'Liquid Restaking', 'Restaked BTC']);

/** A wrapped or staked product carries the word in its name. */
const WRAPPED_WORD = /\b(wrapped|staked|staking)\b/i;

/** An exchange's own product starts with the exchange's name. */
const EXCHANGE_PREFIX = /^(Binance|Coinbase|Bybit|Kraken|Bitget|OKX|Bitfinex|Gemini)\b/;

/** Why a pre-token protocol is not rankable, or null when it is. First matching reason wins. */
export function exclusionReason(p: SnapshotProtocol): string | null {
  if (PRODUCT_CATEGORIES.has(p.category ?? '')) return 'product category (bridge, staking or exchange)';
  if (VERSIONED.test(p.name)) return 'versioned pool name';
  if (WRAPPED_WORD.test(p.name)) return 'wrapped or staked product name';
  if (EXCHANGE_PREFIX.test(p.name)) return 'exchange product name';
  return null;
}

/** Whether a protocol is one the board may rank: pre-token and not a product of a token that trades. */
export function isRankable(p: SnapshotProtocol): boolean {
  return isPreToken(p) && exclusionReason(p) === null;
}

/** One farm step: the action, what it costs, and how long it takes. */
export interface FarmStep {
  text: string;
  cost: string;
  time: string;
}

/** A step as one string within the gate's 20..600 characters. */
export function stepText(step: FarmStep): string {
  let s = `${step.text} Cost: ${step.cost}. Time: ${step.time}.`;
  if (s.length > 600) s = `${s.slice(0, 596)}...`;
  if (s.length < 20) s = `${s} Hold the position and check the protocol's own page.`;
  return s;
}

function chainOf(p: SnapshotProtocol): string {
  return p.chains.length > 0 ? p.chains[0]! : 'its main chain';
}

/** The verdict's standard deposit by the protocol's own TVL: bigger protocols need a bigger footprint. */
function depositFor(p: SnapshotProtocol): number {
  if (p.tvl_usd >= 500_000_000) return 10_000;
  if (p.tvl_usd >= 100_000_000) return 5_000;
  if (p.tvl_usd >= 20_000_000) return 2_500;
  return 1_000;
}

/** Hold window by age: younger protocols get a longer qualifying window. */
function holdDaysFor(age: number | null): number {
  if (age === null) return 45;
  if (age < 180) return 75;
  if (age < 365) return 60;
  if (age < 730) return 45;
  return 30;
}

/** Gas for one transaction in dollars, by chain family (the midpoint of the usual range). */
function gasUsdFor(chain: string): number {
  const c = chain.toLowerCase();
  if (c.includes('ethereum') || c.includes('mainnet')) return 7;
  if (c.includes('solana')) return 0.05;
  if (c.includes('tron') || c.includes('bsc') || c.includes('bnb')) return 0.5;
  return 1.75;
}

/** Gas for one setup transaction, in words, by chain family. */
function gasFor(chain: string): string {
  const c = chain.toLowerCase();
  if (c.includes('ethereum') || c.includes('mainnet')) return '$3-12 of Ethereum gas';
  if (c.includes('solana')) return 'under $0.05 of Solana fees';
  if (c.includes('tron') || c.includes('bsc') || c.includes('bnb')) return 'about $0.10-1 of gas';
  return 'about $0.50-3 of gas';
}

/** The category's qualifying action, in the words a farmer can follow. */
function actionFor(p: SnapshotProtocol, capital: number, chain: string): string {
  const c = (p.category ?? '').toLowerCase();
  const name = p.name;
  if (c.includes('lend') || c.includes('cdp') || c.includes('collateral'))
    return `Supply $${capital} of USDC to ${name} on ${chain}, then borrow a small amount against it so both sides of the market count you.`;
  if (c.includes('dex') || c.includes('yield') || c.includes('leveraged farm') || c.includes('options'))
    return `Provide $${capital} of liquidity to ${name}'s deepest pool on ${chain} and leave it earning.`;
  if (c.includes('bridge'))
    return `Bridge $${capital} of USDC into ${chain} through ${name}, then use the bridged funds once in the destination app.`;
  if (c.includes('staking') || c.includes('restak'))
    return `Stake $${capital} of the chain's staking asset through ${name} and keep the receipt token.`;
  if (c.includes('perpetual') || c.includes('derivative') || c.includes('basis'))
    return `Deposit $${capital} of USDC as margin on ${name} and open one small, hedged position.`;
  if (c.includes('prediction'))
    return `Fund $${capital} and take one small position in a liquid market on ${name}.`;
  if (c.includes('curator') || c.includes('allocator') || c.includes('aggregator'))
    return `Deposit $${capital} into ${name}'s largest vault on ${chain} and keep the vault shares.`;
  if (c.includes('stable'))
    return `Mint or deposit $${capital} of the stable asset through ${name} on ${chain}.`;
  if (c.includes('rwa'))
    return `Mint $${capital} of ${name}'s yield asset on ${chain} and hold it.`;
  if (c.includes('insurance'))
    return `Buy $${capital} of cover from ${name} on ${chain} and keep the policy active.`;
  if (c.includes('privacy'))
    return `Deposit $${capital} into ${name} on ${chain} and keep the balance parked there.`;
  return `Deposit $${capital} of USDC into ${name} on ${chain} and keep the position open.`;
}

/** The weekly qualifying action, by category. */
function weeklyFor(p: SnapshotProtocol): string {
  const c = (p.category ?? '').toLowerCase();
  if (c.includes('lend') || c.includes('cdp')) return 'add a small supply or repay and re-borrow, so the account stays active on both sides';
  if (c.includes('dex') || c.includes('yield')) return 'make one small swap or rebalance the LP position';
  if (c.includes('bridge')) return 'bridge a small amount back or forth';
  if (c.includes('perpetual') || c.includes('derivative')) return 'open and close one small trade';
  if (c.includes('prediction')) return 'take one small position in a new market';
  return 'make one small deposit, withdrawal or governance action';
}

/** The farm assumptions every verdict is priced at (the page lets a reader change them). */
export const FARM_ASSUMPTIONS = { drop_share: 0.05, tbill_rate: 0.04, farm_per_hour: 20 };

/**
 * The farm verdict's arithmetic at the standard assumptions: a deposit's share of TVL
 * earns that share of a drop worth drop_share of the implied value; gas for setup, the
 * weekly actions and the exit, plus the deposit's T-bill opportunity cost, come off.
 * The exit line is the TVL at which the same deposit stops paying (model value held).
 */
export function farmVerdict(p: SnapshotProtocol, implied: number, age: number | null): FarmVerdict {
  const deposit = depositFor(p);
  const weeks = Math.max(4, Math.round(holdDaysFor(age) / 7));
  const gas = gasUsdFor(chainOf(p));
  const txs = 2 + weeks + 1;
  const share = deposit / (p.tvl_usd + deposit);
  const gross = implied * FARM_ASSUMPTIONS.drop_share * share;
  const fees = gas * txs;
  const opportunity = deposit * FARM_ASSUMPTIONS.tbill_rate * (weeks / 52);
  const net = gross - fees - opportunity;
  const hours = 0.5 + weeks / 6 + 0.5;
  const perHour = net / hours;
  const verdict: FarmVerdict['verdict'] = net <= 0 ? 'Skip' : perHour >= FARM_ASSUMPTIONS.farm_per_hour ? 'Farm' : 'Marginal';
  const breakShare = implied > 0 ? (fees + opportunity) / (implied * FARM_ASSUMPTIONS.drop_share) : 1;
  const exitTvl = breakShare > 0 && breakShare < 1 ? Math.round(deposit * (1 / breakShare - 1)) : null;
  return {
    verdict,
    deposit_usd: deposit,
    drop_share: FARM_ASSUMPTIONS.drop_share,
    weeks,
    gross_usd: round2(gross),
    fees_usd: round2(fees),
    opportunity_usd: round2(opportunity),
    net_usd: round2(net),
    per_hour_usd: round2(perHour),
    exit_tvl_usd: exitTvl,
  };
}

function fmtUsdShort(n: number): string {
  if (Math.abs(n) >= 1e9) return `$${(n / 1e9).toFixed(2)}B`;
  if (Math.abs(n) >= 1e6) return `$${(n / 1e6).toFixed(1)}M`;
  if (Math.abs(n) >= 1e3) return `$${Math.round(n / 1e3)}K`;
  return `$${Math.round(n)}`;
}

/**
 * A protocol's farm plan: nine steps, the verdict first, then the actions with their
 * costs and times, derived from the protocol's own record (category, chains, TVL, age)
 * and the model's implied value — never from a hand-written list of names. The last
 * step sums the whole position: capital at risk, total gas, total attention.
 */
export function farmSteps(p: SnapshotProtocol, age: number | null, verdict: FarmVerdict): FarmStep[] {
  const chain = chainOf(p);
  const capital = verdict.deposit_usd;
  const hold = holdDaysFor(age);
  const gas = gasFor(chain);
  const hours = 0.5 + verdict.weeks / 6 + 0.5;
  const exitNote =
    verdict.exit_tvl_usd !== null
      ? `Exit if TVL falls below ${fmtUsdShort(verdict.exit_tvl_usd)}: at that size the same deposit no longer covers its costs.`
      : 'No exit line pays at this size: the expected drop does not cover gas and opportunity cost.';
  return [
    {
      text: `Verdict ${verdict.verdict}: at a $${capital} deposit, a 5% drop share and ${verdict.weeks} weeks, the expected drop is $${verdict.gross_usd}, costs $${verdict.fees_usd} of gas plus $${verdict.opportunity_usd} of T-bill opportunity, net $${verdict.net_usd} ($${verdict.per_hour_usd} per hour of attention). ${exitNote}`,
      cost: 'nothing to read the verdict; the assumptions are printed on the board',
      time: '1 minute',
    },
    {
      text: `Use a fresh wallet that holds only the funds you plan to farm with ${p.name}; keep the seed phrase offline and never connect it to a claim site.`,
      cost: `${gas} for the first transaction`,
      time: '5 minutes',
    },
    {
      text: `Open ${p.name}'s official app from its own site or docs — never a search ad, a DM link or a look-alike domain — and confirm it runs a points or rewards program before you deposit; screenshot the program's terms and the app's contract addresses.`,
      cost: 'nothing to read the terms; a wrong site costs the whole deposit',
      time: '10 minutes',
    },
    {
      text: actionFor(p, capital, chain),
      cost: `$${capital} of capital plus ${gas}`,
      time: '15 minutes to set up',
    },
    {
      text: `Each week, ${weeklyFor(p)}, so the wallet reads as an active user and not a one-day deposit.`,
      cost: `${gas} a week`,
      time: '10 minutes a week',
    },
    {
      text: `Hold the position for at least ${hold} days so the activity lands in more than one snapshot of the protocol's user base.`,
      cost: `the $${capital} stays in the position; smart-contract risk is real and no airdrop is promised`,
      time: `${hold} days`,
    },
    {
      text: `Check ${p.name}'s own points or rewards page from its official link only; a real claim never asks you to pay or to reveal your seed phrase.`,
      cost: 'nothing to check, and never pay to claim',
      time: '10 minutes',
    },
    {
      text: `Log the wallet, dates, amounts and transaction hashes so you can repeat the position or unwind it cleanly.`,
      cost: 'nothing but the log',
      time: '5 minutes',
    },
    {
      text: `The whole position in one line: $${capital} of capital at smart-contract risk for ${verdict.weeks} weeks, about $${verdict.fees_usd} of gas across setup, weekly actions and exit, $${verdict.opportunity_usd} of T-bill opportunity given up, and about ${hours.toFixed(1)} hours of attention. If no token ever comes, the gas, the opportunity and the hours are spent either way — size it so that outcome is survivable.`,
      cost: `$${verdict.fees_usd} of gas plus $${verdict.opportunity_usd} of opportunity, worst case`,
      time: `about ${hours.toFixed(1)} hours over ${verdict.weeks} weeks`,
    },
  ];
}

/** The snapshot out of a file's text, refused unless it is the shape the model scores. */
export function parseSnapshot(text: string): Snapshot {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new SnapshotError('snapshot.json is not JSON');
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) throw new SnapshotError('snapshot.json is not a JSON object');
  const o = raw as Record<string, unknown>;
  if (typeof o.as_of !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(o.as_of)) throw new SnapshotError('snapshot.json has no as_of date');
  if (typeof o.source !== 'string') throw new SnapshotError('snapshot.json has no source');
  if (typeof o.floor_usd !== 'number' || !Number.isSafeInteger(o.floor_usd) || o.floor_usd <= 0) throw new SnapshotError('snapshot.json has no floor_usd');
  if (!Array.isArray(o.protocols)) throw new SnapshotError('snapshot.json has no protocols array');
  if (!Array.isArray(o.watchlist) || o.watchlist.some((s) => typeof s !== 'string')) throw new SnapshotError('snapshot.json has no watchlist of slugs');
  const protocols = o.protocols.map((v, i) => {
    if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new SnapshotError(`snapshot.json's protocol ${i} is not an object`);
    const p = v as Record<string, unknown>;
    if (typeof p.slug !== 'string' || typeof p.name !== 'string' || typeof p.tvl_usd !== 'number' || !Number.isFinite(p.tvl_usd)) {
      throw new SnapshotError(`snapshot.json's protocol ${i} lacks a slug, a name or a TVL`);
    }
    return {
      slug: p.slug,
      name: p.name,
      category: typeof p.category === 'string' ? p.category : null,
      chains: Array.isArray(p.chains) ? p.chains.filter((c): c is string => typeof c === 'string') : [],
      tvl_usd: p.tvl_usd,
      change_7d: typeof p.change_7d === 'number' && Number.isFinite(p.change_7d) ? p.change_7d : null,
      mcap_usd: typeof p.mcap_usd === 'number' && Number.isFinite(p.mcap_usd) ? p.mcap_usd : null,
      listed_at: typeof p.listed_at === 'string' ? p.listed_at : null,
      gecko_id: typeof p.gecko_id === 'string' ? p.gecko_id : null,
      symbol: typeof p.symbol === 'string' ? p.symbol : null,
    };
  });
  return {
    as_of: o.as_of,
    source: o.source,
    floor_usd: o.floor_usd,
    protocols,
    watchlist: o.watchlist as string[],
  };
}

/** Why a board is not one the gate will take, or null. */
export function boardIssue(board: BoardRow[], snapshot: Snapshot): string | null {
  const slugs = new Set(board.map((r) => r.slug));
  const missing = snapshot.watchlist.filter((s) => !slugs.has(s));
  if (missing.length > 0) return `the board misses ${missing.length} watchlist slug${missing.length === 1 ? '' : 's'}: ${missing.slice(0, 5).join(', ')}`;
  if (board.length < 100) return `the board holds ${board.length} rows, under the gate's 100`;
  const ranks = board.map((r) => r.rank).sort((a, b) => a - b);
  for (let i = 0; i < ranks.length; i++) if (ranks[i] !== i + 1) return `rank ${i + 1} is ${ranks[i]}`;
  for (let i = 1; i < board.length; i++) if (board[i]!.implied_value_usd > board[i - 1]!.implied_value_usd) return `row ${i + 1} outranks row ${i} on implied value`;
  if (board.length >= 2 && board[0]!.implied_value_usd === board[board.length - 1]!.implied_value_usd) {
    return `all ${board.length} rows share the same implied value $${board[0]!.implied_value_usd}: a board that ranks nothing by value is not a ranking`;
  }
  for (const r of board) {
    const steps = r.farm_steps;
    if (steps.length < 3 || steps.length > 12) return `${r.slug} has ${steps.length} farm steps`;
    for (const s of steps) if (s.length < 20 || s.length > 600) return `${r.slug} has a farm step of ${s.length} characters`;
    if (!Number.isSafeInteger(r.implied_value_usd) || r.implied_value_usd <= 0) return `${r.slug} has implied value ${r.implied_value_usd}`;
  }
  return null;
}

/** The live-token sample the value model is priced on: real market caps, no dust.
 *  The $1M cap floor keeps dust tokens out; TVL carries no floor of its own — the
 *  earlier $10M TVL cut threw away a fifth of the priced comps for no gain, and the
 *  wider sample (110 comps) prices better out of sample. */
function liveSample(snapshot: Snapshot): SnapshotProtocol[] {
  return snapshot.protocols.filter((p) => p.mcap_usd !== null && p.mcap_usd >= 1_000_000 && p.tvl_usd > 0);
}

/** Every category present in the live sample gets a (shrunk) effect; unseen categories price at zero. */
function dummyCategories(sample: SnapshotProtocol[]): string[] {
  const present = new Set<string>();
  for (const p of sample) present.add(p.category ?? 'Uncategorized');
  return [...present].sort();
}

type ValueVariant = 'curve' | 'curve+category' | 'curve+category+growth' | 'curve+category+age';
const VALUE_VARIANTS: ValueVariant[] = ['curve', 'curve+category', 'curve+category+growth', 'curve+category+age'];

/** One value-model design row: intercept, ln TVL, optional category dummies, optional extra term. */
function valueFeatures(p: SnapshotProtocol, asOf: string, dummies: string[], variant: ValueVariant, ageFill: number): number[] {
  const row: number[] = [1, Math.log(Math.max(p.tvl_usd, 1))];
  if (variant !== 'curve') {
    const cat = p.category ?? 'Uncategorized';
    for (const d of dummies) row.push(cat === d ? 1 : 0);
  }
  if (variant === 'curve+category+growth') row.push(Math.min(100, Math.max(-50, finite(p.change_7d, 0))) / 100);
  if (variant === 'curve+category+age') {
    const age = ageDays(asOf, p.listed_at);
    row.push((age ?? ageFill) / 365);
  }
  return row;
}

function valuePenalty(dummies: string[], variant: ValueVariant): number[] {
  // Only the category effects (and any extra term) are shrunk; intercept and slope are not.
  const pen: number[] = [0, 0];
  if (variant !== 'curve') for (let i = 0; i < dummies.length; i++) pen.push(1);
  if (variant === 'curve+category+growth' || variant === 'curve+category+age') pen.push(1);
  return pen;
}

/** Fit one value variant; returns coefficients or null. */
function fitValue(sample: SnapshotProtocol[], asOf: string, dummies: string[], variant: ValueVariant, lambda: number, ageFill: number): number[] | null {
  const X = sample.map((p) => valueFeatures(p, asOf, dummies, variant, ageFill));
  const y = sample.map((p) => Math.log(p.mcap_usd!));
  return ridgeFit(X, y, lambda, valuePenalty(dummies, variant));
}

/** Leave-one-out predictions of a value variant on the live sample (dollars). */
function valueLoo(sample: SnapshotProtocol[], asOf: string, dummies: string[], variant: ValueVariant, lambda: number, ageFill: number): number[] {
  const pred: number[] = [];
  for (let i = 0; i < sample.length; i++) {
    const rest = sample.filter((_, j) => j !== i);
    const beta = fitValue(rest, asOf, dummies, variant, lambda, ageFill);
    pred.push(beta === null ? 0 : Math.exp(dot(valueFeatures(sample[i]!, asOf, dummies, variant, ageFill), beta)));
  }
  return pred;
}

/** The v1 baselines, leave-one-out on the same sample, so the comparison is honest. */
function baselineMisses(sample: SnapshotProtocol[], asOf: string): { name: string; miss: number }[] {
  const actual = sample.map((p) => p.mcap_usd!);
  const ratios = sample.map((p) => p.mcap_usd! / p.tvl_usd);
  const flat: number[] = [];
  const catMed: number[] = [];
  const v1form: number[] = [];
  for (let i = 0; i < sample.length; i++) {
    const rest = ratios.filter((_, j) => j !== i);
    const globalMed = Math.min(1.5, Math.max(0.05, median(rest)));
    flat.push(sample[i]!.tvl_usd * globalMed);
    const sameCat = sample.filter((p, j) => j !== i && (p.category ?? 'Uncategorized') === (sample[i]!.category ?? 'Uncategorized')).map((p) => p.mcap_usd! / p.tvl_usd);
    const med = sameCat.length >= 3 ? Math.min(1.5, Math.max(0.05, median(sameCat))) : globalMed;
    catMed.push(sample[i]!.tvl_usd * med);
    const growth = 1 + (Math.min(100, Math.max(-50, finite(sample[i]!.change_7d, 0))) / 100) * 0.4;
    const age = ageDays(asOf, sample[i]!.listed_at) ?? 365;
    const maturity = 0.55 + (Math.min(Math.max(age, 0), 1095) / 1095) * 0.45;
    v1form.push(sample[i]!.tvl_usd * med * growth * maturity);
  }
  return [
    { name: 'flat global multiple', miss: round4(missFactor(flat, actual)) },
    { name: 'category median multiple', miss: round4(missFactor(catMed, actual)) },
    { name: 'v1 form (multiple x growth x maturity)', miss: round4(missFactor(v1form, actual)) },
  ];
}

const ODDS_TERMS = ['age_years', 'ln_tvl', 'growth', 'category_launch_share'] as const;
type OddsTerm = (typeof ODDS_TERMS)[number];

/** Category launch shares over a protocol set: the peers' record, per category. */
function categoryShares(protocols: SnapshotProtocol[]): Map<string, number> {
  const total = new Map<string, number>();
  const live = new Map<string, number>();
  for (const p of protocols) {
    const cat = p.category ?? 'Uncategorized';
    total.set(cat, (total.get(cat) ?? 0) + 1);
    if (!isPreToken(p)) live.set(cat, (live.get(cat) ?? 0) + 1);
  }
  const shares = new Map<string, number>();
  for (const [cat, n] of total) shares.set(cat, (live.get(cat) ?? 0) / n);
  return shares;
}

/** Raw (unstandardized) odds features for one protocol, in ODDS_TERMS order, plus missing flags. */
function oddsRaw(p: SnapshotProtocol, asOf: string, shares: Map<string, number>, ageFill: number): { values: number[]; ageMissing: number; growthMissing: number } {
  const age = ageDays(asOf, p.listed_at);
  return {
    values: [
      (age ?? ageFill) / 365,
      Math.log(Math.max(p.tvl_usd, 1)),
      Math.min(100, Math.max(-50, finite(p.change_7d, 0))) / 100,
      shares.get(p.category ?? 'Uncategorized') ?? 0,
    ],
    ageMissing: age === null ? 1 : 0,
    growthMissing: p.change_7d === null ? 1 : 0,
  };
}

/** Standardization stats for the four odds terms over a protocol set. */
function oddsStats(protocols: SnapshotProtocol[], asOf: string, shares: Map<string, number>, ageFill: number): { means: number[]; sds: number[] } {
  const rows = protocols.map((p) => oddsRaw(p, asOf, shares, ageFill).values);
  const means: number[] = [];
  const sds: number[] = [];
  for (let j = 0; j < 4; j++) {
    const col = rows.map((r) => r[j]!);
    const mean = col.reduce((s, v) => s + v, 0) / col.length;
    const sd = Math.sqrt(col.reduce((s, v) => s + (v - mean) ** 2, 0) / col.length) || 1;
    means.push(mean);
    sds.push(sd);
  }
  return { means, sds };
}

/** One standardized odds design row for a chosen term set (intercept first, flags last). */
function oddsFeatures(p: SnapshotProtocol, asOf: string, shares: Map<string, number>, ageFill: number, stats: { means: number[]; sds: number[] }, terms: OddsTerm[]): number[] {
  const raw = oddsRaw(p, asOf, shares, ageFill);
  const row: number[] = [1];
  ODDS_TERMS.forEach((term, j) => {
    if (terms.includes(term)) row.push((raw.values[j]! - stats.means[j]!) / stats.sds[j]!);
  });
  row.push(raw.ageMissing, raw.growthMissing);
  return row;
}

/** 10-fold cross-validated Brier of an odds term set (folds by slug order, shares refit per fold). */
function oddsCvBrier(protocols: SnapshotProtocol[], asOf: string, ageFill: number, terms: OddsTerm[]): number {
  const sorted = [...protocols].sort((a, b) => (a.slug < b.slug ? -1 : 1));
  const probs: number[] = new Array<number>(sorted.length).fill(0);
  const outcomes = sorted.map((p) => (isPreToken(p) ? 0 : 1));
  for (let fold = 0; fold < 10; fold++) {
    const train = sorted.filter((_, i) => i % 10 !== fold);
    const shares = categoryShares(train);
    const stats = oddsStats(train, asOf, shares, ageFill);
    const X = train.map((p) => oddsFeatures(p, asOf, shares, ageFill, stats, terms));
    const y = train.map((p) => (isPreToken(p) ? 0 : 1));
    const beta = logitFit(X, y, 0.1, 25);
    sorted.forEach((p, i) => {
      if (i % 10 === fold) probs[i] = sigmoid(dot(oddsFeatures(p, asOf, shares, ageFill, stats, terms), beta));
    });
  }
  return brierScore(probs, outcomes);
}

/** FNV-1a over a canonical string: the board's checksum, recomputed by the page. */
function checksumOf(rows: { slug: string; implied_value_usd: number }[]): string {
  let h = 0x811c9dc5;
  const text = rows.map((r) => `${r.slug}:${r.implied_value_usd}`).join('|');
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** The live-token protocols, by market cap, for the Live token view (the market's own values). */
export function liveRows(snapshot: Snapshot): LiveRow[] {
  return snapshot.protocols
    .filter((p) => !isPreToken(p) && p.category !== 'CEX')
    .sort((a, b) => (b.mcap_usd ?? 0) - (a.mcap_usd ?? 0) || b.tvl_usd - a.tvl_usd)
    .slice(0, 24)
    .map((p) => ({
      slug: p.slug,
      name: p.name,
      category: p.category,
      chains: p.chains,
      tvl_usd: p.tvl_usd,
      mcap_usd: p.mcap_usd,
      change_7d: p.change_7d,
      mcap_tvl: p.mcap_usd !== null && p.tvl_usd > 0 ? round4(p.mcap_usd / p.tvl_usd) : null,
    }));
}

/**
 * The whole radar: fit both stages on the snapshot, choose each stage's terms by its
 * out-of-sample score, bootstrap the value stage for intervals, score the board
 * (watchlist + early + off-list with a parent discount), account for all 758
 * protocols in the ledger, and pack the dashboard's compact data.
 */
export function buildRadar(snapshot: Snapshot): { board: BoardRow[]; radar: RadarData } {
  const asOf = snapshot.as_of;
  const sample = liveSample(snapshot);
  const dummies = dummyCategories(sample);
  const sampleAges = sample.map((p) => ageDays(asOf, p.listed_at)).filter((a): a is number => a !== null);
  const ageFill = sampleAges.length > 0 ? median(sampleAges) : 365;
  const actual = sample.map((p) => p.mcap_usd!);

  // Stage one: pick the ridge strength on the category variant, then the variant itself.
  // A more complex variant must beat the simpler one by 0.3% of LOO miss to replace it:
  // differences smaller than that are noise on a hundred-odd samples, and the simpler model wins ties.
  let lambda = 20;
  let bestLambdaMiss = Infinity;
  for (const candidate of [5, 20, 50, 100]) {
    const miss = missFactor(valueLoo(sample, asOf, dummies, 'curve+category', candidate, ageFill), actual);
    if (miss < bestLambdaMiss) {
      bestLambdaMiss = miss;
      lambda = candidate;
    }
  }
  const valueVariants: VariantScore[] = [];
  let chosenVariant: ValueVariant = 'curve';
  let chosenMiss = Infinity;
  let chosenLoo: number[] = [];
  for (const variant of VALUE_VARIANTS) {
    const loo = valueLoo(sample, asOf, dummies, variant, lambda, ageFill);
    const miss = missFactor(loo, actual);
    valueVariants.push({ name: variant, terms: variant, score: round4(miss), chosen: false });
    if (miss < chosenMiss * 0.997) {
      chosenMiss = miss;
      chosenVariant = variant;
      chosenLoo = loo;
    }
  }
  for (const v of valueVariants) v.chosen = v.name === chosenVariant;
  const betaRaw = fitValue(sample, asOf, dummies, chosenVariant, lambda, ageFill) ?? [0, 0];
  // Round the shipped coefficients first, then price everything with the rounded ones:
  // the page runs the identical arithmetic and lands on the identical dollars.
  const beta = betaRaw.map((b) => Math.round(b * 1e6) / 1e6);
  // Price with the rounded category effects exactly as shipped in the data file, so
  // the page's recomputation lands on the identical dollars.
  const effectByCat = new Map<string, number>();
  if (chosenVariant !== 'curve') dummies.forEach((c, i) => effectByCat.set(c, round4(beta[2 + i]!)));
  const extraCoef =
    chosenVariant === 'curve+category+growth' || chosenVariant === 'curve+category+age' ? beta[2 + dummies.length]! : 0;
  const launchOf = (p: SnapshotProtocol): number => {
    let ln = beta[0]! + beta[1]! * Math.log(Math.max(p.tvl_usd, 1)) + (effectByCat.get(p.category ?? 'Uncategorized') ?? 0);
    if (chosenVariant === 'curve+category+growth') ln += extraCoef * (Math.min(100, Math.max(-50, finite(p.change_7d, 0))) / 100);
    if (chosenVariant === 'curve+category+age') ln += extraCoef * ((ageDays(asOf, p.listed_at) ?? ageFill) / 365);
    return Math.exp(Math.min(30, Math.max(-5, ln)));
  };
  const looResiduals = sample.map((p, i) => Math.log(actual[i]! / Math.max(chosenLoo[i]!, 1)));
  const sigma = Math.sqrt(looResiduals.reduce((s, r) => s + r * r, 0) / Math.max(looResiduals.length, 1));

  // Walk-forward: fit on the earlier-listed 60% of the sample, price the rest.
  const dated = sample.filter((p) => p.listed_at !== null).sort((a, b) => (a.listed_at! < b.listed_at! ? -1 : 1));
  const cut = Math.floor(dated.length * 0.6);
  const wfBeta = fitValue(dated.slice(0, cut), asOf, dummies, chosenVariant, lambda, ageFill);
  const wfMiss =
    wfBeta === null
      ? 0
      : missFactor(
          dated.slice(cut).map((p) => Math.exp(dot(valueFeatures(p, asOf, dummies, chosenVariant, ageFill), wfBeta))),
          dated.slice(cut).map((p) => p.mcap_usd!),
        );

  // Stage two: pick the odds terms by 10-fold Brier (full set, then each deletion).
  const allAges = snapshot.protocols.map((p) => ageDays(asOf, p.listed_at)).filter((a): a is number => a !== null);
  const oddsAgeFill = allAges.length > 0 ? median(allAges) : 365;
  const oddsVariants: VariantScore[] = [];
  let chosenTerms: OddsTerm[] = [...ODDS_TERMS];
  let chosenCv = Infinity;
  // Candidate term sets in increasing complexity; a larger set must beat the best
  // smaller one by 0.002 of CV Brier to replace it (parsimony: near-ties go simple).
  const termLabel = (t: OddsTerm): string => ({ age_years: 'age', ln_tvl: 'size', growth: 'growth', category_launch_share: 'category share' })[t];
  const termSets: OddsTerm[][] = [
    ['age_years'],
    ['category_launch_share'],
    ['age_years', 'category_launch_share'],
    ['age_years', 'ln_tvl'],
    ['ln_tvl', 'category_launch_share'],
    ['age_years', 'growth'],
    ['growth', 'category_launch_share'],
    ['ln_tvl', 'growth'],
    ...ODDS_TERMS.map((t) => ODDS_TERMS.filter((x) => x !== t)),
    [...ODDS_TERMS],
  ];
  for (const terms of termSets) {
    const cv = oddsCvBrier(snapshot.protocols, asOf, oddsAgeFill, terms);
    oddsVariants.push({ name: terms.map(termLabel).join(' + '), terms: terms.join('+'), score: round4(cv), chosen: false });
    if (cv < chosenCv - 0.002) {
      chosenCv = cv;
      chosenTerms = terms;
    }
  }
  for (const v of oddsVariants) v.chosen = v.terms === chosenTerms.join('+');
  const sharesAll = categoryShares(snapshot.protocols);
  // Round the shares to the shipped precision before pricing, so the page's odds
  // recomputation uses the identical inputs.
  for (const [cat, share] of sharesAll) sharesAll.set(cat, round4(share));
  const statsAll = oddsStats(snapshot.protocols, asOf, sharesAll, oddsAgeFill);
  const oddsBetaRaw = logitFit(
    snapshot.protocols.map((p) => oddsFeatures(p, asOf, sharesAll, oddsAgeFill, statsAll, chosenTerms)),
    snapshot.protocols.map((p) => (isPreToken(p) ? 0 : 1)),
    0.1,
    25,
  );
  const oddsBeta = oddsBetaRaw.map((b) => Math.round(b * 1e6) / 1e6);
  const means = statsAll.means.map((m) => Math.round(m * 1e6) / 1e6);
  const sds = statsAll.sds.map((s) => Math.round(s * 1e6) / 1e6);
  const statsRounded = { means, sds };
  const oddsOf = (p: SnapshotProtocol): number =>
    Math.min(0.999, Math.max(0.001, sigmoid(dot(oddsFeatures(p, asOf, sharesAll, oddsAgeFill, statsRounded, chosenTerms), oddsBeta))));
  const outcomesAll = snapshot.protocols.map((p) => (isPreToken(p) ? 0 : 1));
  const baseRate = outcomesAll.reduce((s, v) => s + v, 0) / outcomesAll.length;
  const oddsInSample = brierScore(snapshot.protocols.map(oddsOf), outcomesAll);
  const oddsBase = brierScore(outcomesAll.map(() => baseRate), outcomesAll);

  // The board: watchlist + every rankable pre-token protocol. Above-floor off-list rows
  // carry a parent discount from rules the snapshot itself can check: a same-brand
  // sibling in the snapshot (same first name token) means one launch likely covers the
  // family (x0.5), a sibling that already records a token means the family launched
  // (x0.25), and a stablecoin-wrapper category is a wrapper of a token that trades
  // (x0.25). No sibling and no wrapper category: no discount.
  const watchlistSet = new Set(snapshot.watchlist);
  const bySlug = new Map(snapshot.protocols.map((p) => [p.slug, p]));
  const GENERIC_BRAND = new Set(['defi', 'the', 'crypto', 'finance', 'financial', 'protocol', 'labs', 'network', 'capital', 'markets', 'dao']);
  const brandOf = (name: string): string => name.split(' ')[0]!.toLowerCase();
  const brandGroups = new Map<string, SnapshotProtocol[]>();
  for (const p of snapshot.protocols) {
    const brand = brandOf(p.name);
    if (brand.length < 3 || GENERIC_BRAND.has(brand)) continue;
    const group = brandGroups.get(brand) ?? [];
    group.push(p);
    brandGroups.set(brand, group);
  }
  const discountOf = (p: SnapshotProtocol): number | null => {
    if (watchlistSet.has(p.slug) || p.tvl_usd < snapshot.floor_usd) return null;
    if (p.category === 'Stablecoin Wrapper') return 0.25;
    const siblings = (brandGroups.get(brandOf(p.name)) ?? []).filter((s) => s.slug !== p.slug);
    if (siblings.length === 0) return null;
    return siblings.some((s) => !isPreToken(s)) ? 0.25 : 0.5;
  };
  interface Scored {
    p: SnapshotProtocol;
    age: number | null;
    launch: number;
    odds: number;
    offList: boolean;
    discount: number | null;
    implied: number;
  }
  const chosen = new Map<string, SnapshotProtocol>();
  for (const slug of snapshot.watchlist) {
    const p = bySlug.get(slug);
    if (p !== undefined) chosen.set(slug, p);
  }
  for (const p of snapshot.protocols) if (isRankable(p)) chosen.set(p.slug, p);
  const scored: Scored[] = [...chosen.values()].map((p) => {
    const offList = !watchlistSet.has(p.slug) && p.tvl_usd >= snapshot.floor_usd;
    const discount = discountOf(p);
    const launch = launchOf(p);
    const odds = oddsOf(p);
    const implied = Math.max(1, Math.round(launch * odds * (discount ?? 1)));
    return { p, age: ageDays(asOf, p.listed_at), launch, odds, offList, discount, implied };
  });
  scored.sort((a, b) => b.implied - a.implied || (a.p.slug < b.p.slug ? -1 : 1));

  // Bootstrap the value stage: 200 seeded refits. Rank bands come from the refits'
  // implied values; value intervals are predictive — each refit also draws one
  // leave-one-out residual, so the P25–P75 band carries the model's real error, not
  // just parameter wobble (parameter-only bands cover almost nothing).
  const rand = rng(0xc0ffee);
  const bootPred: number[][] = scored.map(() => []);
  const bootRanks: number[][] = scored.map(() => []);
  const bootSamplePred: number[][] = sample.map(() => []);
  const drawResidual = (): number => looResiduals[Math.floor(rand() * looResiduals.length)]!;
  for (let b = 0; b < 200; b++) {
    const resample = sample.map(() => sample[Math.floor(rand() * sample.length)]!);
    const bb = fitValue(resample, asOf, dummies, chosenVariant, lambda, ageFill);
    if (bb === null) continue;
    const implieds = scored.map((s) => {
      const launch = Math.exp(Math.min(30, Math.max(-5, dot(valueFeatures(s.p, asOf, dummies, chosenVariant, ageFill), bb))));
      return launch * s.odds * (s.discount ?? 1);
    });
    const order = implieds.map((v, i) => [v, i] as [number, number]).sort((x, y) => y[0] - x[0]);
    order.forEach(([, idx], pos) => bootRanks[idx]!.push(pos + 1));
    scored.forEach((s, i) => bootPred[i]!.push(implieds[i]! * Math.exp(drawResidual())));
    sample.forEach((p, i) => {
      const pred = Math.exp(Math.min(30, Math.max(-5, dot(valueFeatures(p, asOf, dummies, chosenVariant, ageFill), bb))));
      bootSamplePred[i]!.push(pred * Math.exp(drawResidual()));
    });
  }
  let covered = 0;
  let covered80 = 0;
  sample.forEach((p, i) => {
    const lo = quantile(bootSamplePred[i]!, 0.25);
    const hi = quantile(bootSamplePred[i]!, 0.75);
    if (actual[i]! >= lo && actual[i]! <= hi) covered++;
    const lo80 = quantile(bootSamplePred[i]!, 0.1);
    const hi80 = quantile(bootSamplePred[i]!, 0.9);
    if (actual[i]! >= lo80 && actual[i]! <= hi80) covered80++;
  });
  const coverage = sample.length > 0 ? covered / sample.length : 0;
  const coverage80 = sample.length > 0 ? covered80 / sample.length : 0;

  const board: BoardRow[] = scored.map((s, i) => {
    const verdict = farmVerdict(s.p, s.implied, s.age);
    const cat = s.p.category ?? 'Uncategorized';
    return {
      rank: i + 1,
      slug: s.p.slug,
      name: s.p.name,
      category: s.p.category,
      chains: s.p.chains,
      tvl_usd: s.p.tvl_usd,
      change_7d: s.p.change_7d,
      mcap_usd: s.p.mcap_usd,
      listed_at: s.p.listed_at,
      gecko_id: s.p.gecko_id,
      symbol: s.p.symbol,
      token_status: 'pre-token',
      age_days: s.age,
      on_watchlist: watchlistSet.has(s.p.slug),
      off_list: s.offList,
      launch_value_usd: Math.round(s.launch),
      token_odds: round4(s.odds),
      parent_discount: s.discount,
      implied_value_usd: s.implied,
      p25_usd: Math.max(1, Math.round(quantile(bootPred[i]!, 0.25))),
      p75_usd: Math.max(1, Math.round(quantile(bootPred[i]!, 0.75))),
      rank_lo: Math.round(quantile(bootRanks[i]!, 0.1)),
      rank_hi: Math.round(quantile(bootRanks[i]!, 0.9)),
      model: {
        launch_formula: chosenVariant,
        category_effect: effectByCat.get(cat) ?? 0,
        odds_features: {
          age_years: round4((s.age ?? oddsAgeFill) / 365),
          ln_tvl: round4(Math.log(Math.max(s.p.tvl_usd, 1))),
          growth_pct: round4(Math.min(100, Math.max(-50, finite(s.p.change_7d, 0)))),
          category_launch_share: round4(sharesAll.get(cat) ?? 0),
        },
      },
      farm_verdict: verdict,
      farm_steps: farmSteps(s.p, s.age, verdict).map(stepText),
    };
  });

  // The 758 ledger: every protocol in exactly one group, split finely enough that
  // each line names one reason: priced comps apart from tokens with no usable cap,
  // and each excluded product family on its own line.
  const rankedSlugs = new Set(board.map((r) => r.slug));
  const sampleSlugs = new Set(sample.map((p) => p.slug));
  const ledgerMap = new Map<string, { count: number; note: string }>();
  const bump = (group: string, note: string) => {
    const entry = ledgerMap.get(group) ?? { count: 0, note };
    entry.count++;
    ledgerMap.set(group, entry);
  };
  const excludedGroup = (p: SnapshotProtocol): string => {
    const cat = p.category ?? '';
    if (cat === 'Bridge' || cat === 'Canonical Bridge') return 'Excluded: bridge product';
    if (cat === 'Liquid Staking' || cat === 'Liquid Restaking' || cat === 'Restaked BTC') return 'Excluded: staking product';
    if (cat === 'CEX') return 'Excluded: exchange product';
    if (VERSIONED.test(p.name)) return 'Excluded: versioned pool name';
    if (WRAPPED_WORD.test(p.name)) return 'Excluded: wrapped or staked product name';
    if (EXCHANGE_PREFIX.test(p.name)) return 'Excluded: exchange product name';
    return 'Excluded: not rankable';
  };
  for (const p of snapshot.protocols) {
    if (rankedSlugs.has(p.slug)) bump('Ranked on the board', 'pre-token and rankable: watchlist, early and off-list rows');
    else if (!isPreToken(p) && sampleSlugs.has(p.slug)) bump('Priced comps (the fit sample)', 'live tokens the launch-value curve is fitted on');
    else if (!isPreToken(p)) bump('Records a token, no usable cap', 'a token trades but its cap is missing or under $1M, so it cannot price the curve');
    else bump(excludedGroup(p), 'a product of a token that already trades, not a launch of its own');
  }
  const ledger = [...ledgerMap.entries()]
    .map(([group, v]) => ({ group, count: v.count, note: v.note }))
    .sort((a, b) => b.count - a.count || (a.group < b.group ? -1 : 1));

  const live = liveRows(snapshot);
  const early = board.filter((r) => !r.on_watchlist && !r.off_list).length;
  const offList = board.filter((r) => r.off_list).length;
  // Dictionaries for the compact data file: every snapshot category (with its fitted
  // effect, live-sample count and launch share) and every chain, both sorted.
  const allCats = [...new Set(snapshot.protocols.map((p) => p.category ?? 'Uncategorized'))].sort();
  const catIndex = new Map(allCats.map((c, i) => [c, i]));
  const allChains = [...new Set(snapshot.protocols.flatMap((p) => p.chains))].sort();
  const chainIndex = new Map(allChains.map((c, i) => [c, i]));
  const effectOf = (cat: string): number => effectByCat.get(cat) ?? 0;
  const extra =
    chosenVariant === 'curve+category+growth'
      ? { term: 'growth', coef: beta[2 + dummies.length]! }
      : chosenVariant === 'curve+category+age'
        ? { term: 'age_years', coef: beta[2 + dummies.length]! }
        : null;
  const radar: RadarData = {
    as_of: asOf,
    source: snapshot.source,
    floor_usd: snapshot.floor_usd,
    model_version: MODEL_VERSION,
    formula: FORMULA,
    fit: {
      sample_n: sample.length,
      variant: chosenVariant,
      intercept: beta[0]!,
      slope: beta[1]!,
      lambda,
      extra,
      sigma: round4(sigma),
      age_fill: ageFill,
    },
    cats: allCats.map((c) => [
      c,
      effectOf(c),
      sample.filter((p) => (p.category ?? 'Uncategorized') === c).length,
      round4(sharesAll.get(c) ?? 0),
    ]),
    chains: allChains,
    odds: {
      base_rate: round4(baseRate),
      terms: [...chosenTerms],
      beta: oddsBeta,
      means,
      sds,
      age_fill: oddsAgeFill,
    },
    validation: {
      value_variants: valueVariants,
      value_loo_miss: round4(chosenMiss),
      value_walkforward_miss: round4(wfMiss),
      value_baselines: baselineMisses(sample, asOf),
      interval_coverage: round4(coverage),
      interval_coverage_80: round4(coverage80),
      odds_variants: oddsVariants,
      odds_brier: round4(oddsInSample),
      odds_base_brier: round4(oddsBase),
      odds_cv_brier: round4(chosenCv),
    },
    ledger,
    farm_assumptions: FARM_ASSUMPTIONS,
    watchlist_size: snapshot.watchlist.length,
    board_size: board.length,
    early_size: early,
    off_list_size: offList,
    live_size: live.length,
    checksum: checksumOf(board),
    rows: board.map((r) => [
      r.slug,
      r.name,
      catIndex.get(r.category ?? 'Uncategorized')!,
      r.chains.map((c) => chainIndex.get(c)!),
      r.tvl_usd,
      r.change_7d,
      r.age_days,
      (r.on_watchlist ? 1 : 0) + (r.off_list ? 2 : 0),
      r.token_odds,
      r.parent_discount,
      r.implied_value_usd,
      r.p25_usd,
      r.p75_usd,
      r.rank_lo,
      r.rank_hi,
      r.farm_verdict.verdict === 'Farm' ? 0 : r.farm_verdict.verdict === 'Marginal' ? 1 : 2,
    ]),
    live: live.map((r) => [
      r.slug,
      r.name,
      catIndex.get(r.category ?? 'Uncategorized')!,
      r.chains.map((c) => chainIndex.get(c)!),
      r.tvl_usd,
      r.mcap_usd,
      r.change_7d,
    ]),
    scatter: sample.map((p) => [p.tvl_usd, p.mcap_usd!, catIndex.get(p.category ?? 'Uncategorized')!, p.slug, p.name]),
  };
  return { board, radar };
}

/**
 * A compact data script: the dashboard's whole dataset as one script, no fetch and no
 * network. One row per line, so the dossier's source text (capped at 65,536 bytes)
 * carries as much of the data as fits instead of dropping a single-line file whole.
 */
export function dataScript(radar: RadarData): string {
  const { rows, live, scatter, ...rest } = radar;
  const head = JSON.stringify(rest);
  const body = (name: string, arr: unknown[]): string => `"${name}":[\n${arr.map((r) => JSON.stringify(r)).join(',\n')}\n]`;
  return `window.RADAR=${head.slice(0, -1)},${body('rows', rows)},${body('live', live)},${body('scatter', scatter)}};\n`;
}
