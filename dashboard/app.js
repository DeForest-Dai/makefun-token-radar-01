// Token Radar v2 dashboard. Reads window.RADAR (zz-data.js, written into dashboard/ by
// main.ts) and renders the ranked pre-token board, the two-stage model's fit and its
// out-of-sample validation, the 758-protocol ledger, a per-protocol detail drawer with
// the model's own arithmetic and farm verdict, and the live-token view. No network:
// every byte shown is in zz-data.js. The page recomputes each row's launch value, token
// odds and implied value from the shipped coefficients and the row's snapshot figures,
// checks them against board.json's values and the board checksum, and says so in the
// integrity strip — the code and the board visibly run the same arithmetic.
// Deep links: #detail=<slug>, #cat=<category>, #verdict=<Farm|Marginal|Skip>, #tab=live.
(function () {
  'use strict';

  var DATA = window.RADAR;
  if (!DATA) return;
  var app = document.getElementById('board');
  var state = {
    q: '', category: 'all', chain: 'all', verdict: 'all', watchlistOnly: false,
    tab: 'pre-token', sort: 'rank', dir: 1, selected: null,
    deposit: 'tier', drop: DATA.farm_assumptions.drop_share
  };

  // Expand the compact rows: [slug, name, catIdx, chainIdxs, tvl, chg7d, ageDays,
  // flags, odds, discount, implied, p25, p75, rankLo, rankHi, verdict].
  var ROWS = DATA.rows.map(function (r, i) {
    return {
      rank: i + 1, slug: r[0], name: r[1], category: DATA.cats[r[2]][0],
      chains: r[3].map(function (c) { return DATA.chains[c]; }),
      tvl_usd: r[4], change_7d: r[5], age_days: r[6],
      on_watchlist: (r[7] & 1) !== 0, off_list: (r[7] & 2) !== 0,
      token_odds: r[8], parent_discount: r[9], implied_value_usd: r[10],
      p25_usd: r[11], p75_usd: r[12], rank_lo: r[13], rank_hi: r[14],
      verdict_idx: r[15], cat_idx: r[2]
    };
  });
  var LIVE = DATA.live.map(function (r) {
    return {
      slug: r[0], name: r[1], category: DATA.cats[r[2]][0],
      chains: r[3].map(function (c) { return DATA.chains[c]; }),
      tvl_usd: r[4], mcap_usd: r[5], change_7d: r[6]
    };
  });

  var usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: 0 });
  function fmtUsd(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    if (Math.abs(n) >= 1e9) return '$' + (n / 1e9).toFixed(2) + 'B';
    if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(1) + 'M';
    if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'K';
    return usd.format(n);
  }
  function fmtPct(n) {
    if (n === null || n === undefined || !isFinite(n)) return 'n/a';
    return (n > 0 ? '+' : '') + n.toFixed(2) + '%';
  }
  function fmtAge(days) {
    if (days === null || days === undefined) return 'unknown';
    if (days >= 365) return (days / 365).toFixed(1) + 'y';
    return Math.max(0, Math.round(days)) + 'd';
  }

  // --- The model, mirrored from lib/model.ts: same coefficients, same arithmetic. ---
  function launchOf(row) {
    var ln = DATA.fit.intercept + DATA.fit.slope * Math.log(Math.max(row.tvl_usd, 1)) + DATA.cats[row.cat_idx][1];
    if (DATA.fit.extra) {
      if (DATA.fit.extra.term === 'growth') {
        ln += DATA.fit.extra.coef * (Math.min(100, Math.max(-50, row.change_7d || 0)) / 100);
      } else if (DATA.fit.extra.term === 'age_years') {
        ln += DATA.fit.extra.coef * ((row.age_days === null ? DATA.fit.age_fill : row.age_days) / 365);
      }
    }
    return Math.exp(Math.min(30, Math.max(-5, ln)));
  }
  var ODDS_ORDER = ['age_years', 'ln_tvl', 'growth', 'category_launch_share'];
  function oddsOf(row) {
    var ageMissing = row.age_days === null ? 1 : 0;
    var growthMissing = row.change_7d === null ? 1 : 0;
    var raw = {
      age_years: (row.age_days === null ? DATA.odds.age_fill : row.age_days) / 365,
      ln_tvl: Math.log(Math.max(row.tvl_usd, 1)),
      growth: Math.min(100, Math.max(-50, row.change_7d || 0)) / 100,
      category_launch_share: DATA.cats[row.cat_idx][3]
    };
    var z = DATA.odds.beta[0];
    DATA.odds.terms.forEach(function (term, i) {
      var j = ODDS_ORDER.indexOf(term);
      z += DATA.odds.beta[1 + i] * ((raw[term] - DATA.odds.means[j]) / DATA.odds.sds[j]);
    });
    z += DATA.odds.beta[1 + DATA.odds.terms.length] * ageMissing;
    z += DATA.odds.beta[2 + DATA.odds.terms.length] * growthMissing;
    var p = z >= 0 ? 1 / (1 + Math.exp(-z)) : Math.exp(z) / (1 + Math.exp(z));
    return Math.min(0.999, Math.max(0.001, p));
  }
  function impliedOf(row) {
    return Math.max(1, Math.round(launchOf(row) * oddsOf(row) * (row.parent_discount === null ? 1 : row.parent_discount)));
  }
  function checksumOf(rows) {
    var h = 0x811c9dc5;
    var text = rows.map(function (r) { return r.slug + ':' + r.implied_value_usd; }).join('|');
    for (var i = 0; i < text.length; i++) {
      h ^= text.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16).padStart(8, '0');
  }

  // --- Farm economics, mirrored from lib/model.ts (deposit/drop adjustable above). ---
  function chainOf(p) { return p.chains && p.chains.length > 0 ? p.chains[0] : 'its main chain'; }
  function depositFor(p) {
    if (state.deposit !== 'tier') return Number(state.deposit);
    if (p.tvl_usd >= 5e8) return 10000;
    if (p.tvl_usd >= 1e8) return 5000;
    if (p.tvl_usd >= 2e7) return 2500;
    return 1000;
  }
  function holdDaysFor(age) {
    if (age === null || age === undefined) return 45;
    if (age < 180) return 75;
    if (age < 365) return 60;
    if (age < 730) return 45;
    return 30;
  }
  function gasUsdFor(chain) {
    var c = chain.toLowerCase();
    if (c.indexOf('ethereum') >= 0 || c.indexOf('mainnet') >= 0) return 7;
    if (c.indexOf('solana') >= 0) return 0.05;
    if (c.indexOf('tron') >= 0 || c.indexOf('bsc') >= 0 || c.indexOf('bnb') >= 0) return 0.5;
    return 1.75;
  }
  function gasFor(chain) {
    var c = chain.toLowerCase();
    if (c.indexOf('ethereum') >= 0 || c.indexOf('mainnet') >= 0) return '$3-12 of Ethereum gas';
    if (c.indexOf('solana') >= 0) return 'under $0.05 of Solana fees';
    if (c.indexOf('tron') >= 0 || c.indexOf('bsc') >= 0 || c.indexOf('bnb') >= 0) return 'about $0.10-1 of gas';
    return 'about $0.50-3 of gas';
  }
  function farmEconomics(p) {
    var deposit = depositFor(p);
    var weeks = Math.max(4, Math.round(holdDaysFor(p.age_days) / 7));
    var gas = gasUsdFor(chainOf(p));
    var txs = 2 + weeks + 1;
    var share = deposit / (p.tvl_usd + deposit);
    var gross = p.implied_value_usd * state.drop * share;
    var fees = gas * txs;
    var opportunity = deposit * DATA.farm_assumptions.tbill_rate * (weeks / 52);
    var net = gross - fees - opportunity;
    var hours = 0.5 + weeks / 6 + 0.5;
    var perHour = net / hours;
    var verdict = net <= 0 ? 'Skip' : perHour >= DATA.farm_assumptions.farm_per_hour ? 'Farm' : 'Marginal';
    var breakShare = p.implied_value_usd > 0 ? (fees + opportunity) / (p.implied_value_usd * state.drop) : 1;
    var exitTvl = breakShare > 0 && breakShare < 1 ? Math.round(deposit * (1 / breakShare - 1)) : null;
    return { verdict: verdict, deposit: deposit, weeks: weeks, gross: gross, fees: fees, opportunity: opportunity, net: net, perHour: perHour, exitTvl: exitTvl };
  }
  function actionFor(p, capital, chain) {
    var c = (p.category || '').toLowerCase();
    var name = p.name;
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0 || c.indexOf('collateral') >= 0) return 'Supply $' + capital + ' of USDC to ' + name + ' on ' + chain + ', then borrow a small amount against it so both sides of the market count you.';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0 || c.indexOf('leveraged farm') >= 0 || c.indexOf('options') >= 0) return 'Provide $' + capital + ' of liquidity to ' + name + "'s deepest pool on " + chain + ' and leave it earning.';
    if (c.indexOf('bridge') >= 0) return 'Bridge $' + capital + ' of USDC into ' + chain + ' through ' + name + ', then use the bridged funds once in the destination app.';
    if (c.indexOf('staking') >= 0 || c.indexOf('restak') >= 0) return 'Stake $' + capital + " of the chain's staking asset through " + name + ' and keep the receipt token.';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0 || c.indexOf('basis') >= 0) return 'Deposit $' + capital + ' of USDC as margin on ' + name + ' and open one small, hedged position.';
    if (c.indexOf('prediction') >= 0) return 'Fund $' + capital + ' and take one small position in a liquid market on ' + name + '.';
    if (c.indexOf('curator') >= 0 || c.indexOf('allocator') >= 0 || c.indexOf('aggregator') >= 0) return 'Deposit $' + capital + ' into ' + name + "'s largest vault on " + chain + ' and keep the vault shares.';
    if (c.indexOf('stable') >= 0) return 'Mint or deposit $' + capital + ' of the stable asset through ' + name + ' on ' + chain + '.';
    if (c.indexOf('rwa') >= 0) return 'Mint $' + capital + ' of ' + name + "'s yield asset on " + chain + ' and hold it.';
    if (c.indexOf('insurance') >= 0) return 'Buy $' + capital + ' of cover from ' + name + ' on ' + chain + ' and keep the policy active.';
    if (c.indexOf('privacy') >= 0) return 'Deposit $' + capital + ' into ' + name + ' on ' + chain + ' and keep the balance parked there.';
    return 'Deposit $' + capital + ' of USDC into ' + name + ' on ' + chain + ' and keep the position open.';
  }
  function weeklyFor(p) {
    var c = (p.category || '').toLowerCase();
    if (c.indexOf('lend') >= 0 || c.indexOf('cdp') >= 0) return 'add a small supply or repay and re-borrow, so the account stays active on both sides';
    if (c.indexOf('dex') >= 0 || c.indexOf('yield') >= 0) return 'make one small swap or rebalance the LP position';
    if (c.indexOf('bridge') >= 0) return 'bridge a small amount back or forth';
    if (c.indexOf('perpetual') >= 0 || c.indexOf('derivative') >= 0) return 'open and close one small trade';
    if (c.indexOf('prediction') >= 0) return 'take one small position in a new market';
    return 'make one small deposit, withdrawal or governance action';
  }
  function farmSteps(p, eco) {
    var chain = chainOf(p);
    var capital = eco.deposit;
    var hold = holdDaysFor(p.age_days);
    var gas = gasFor(chain);
    var exitNote = eco.exitTvl !== null
      ? 'Exit if TVL falls below ' + fmtUsd(eco.exitTvl) + ': at that size the same deposit no longer covers its costs.'
      : 'No exit line pays at this size: the expected drop does not cover gas and opportunity cost.';
    return [
      { text: 'Verdict ' + eco.verdict + ': at a $' + capital + ' deposit, a ' + Math.round(state.drop * 100) + '% drop share and ' + eco.weeks + ' weeks, the expected drop is $' + eco.gross.toFixed(2) + ', costs $' + eco.fees.toFixed(2) + ' of gas plus $' + eco.opportunity.toFixed(2) + ' of T-bill opportunity, net $' + eco.net.toFixed(2) + ' ($' + eco.perHour.toFixed(2) + ' per hour of attention). ' + exitNote, cost: 'nothing to read the verdict; the assumptions are printed on the board', time: '1 minute' },
      { text: 'Use a fresh wallet that holds only the funds you plan to farm with ' + p.name + '; keep the seed phrase offline and never connect it to a claim site.', cost: gas + ' for the first transaction', time: '5 minutes' },
      { text: actionFor(p, capital, chain), cost: '$' + capital + ' of capital plus ' + gas, time: '15 minutes to set up' },
      { text: 'Each week, ' + weeklyFor(p) + ', so the wallet reads as an active user and not a one-day deposit.', cost: gas + ' a week', time: '10 minutes a week' },
      { text: 'Hold the position for at least ' + hold + " days so the activity lands in more than one snapshot of the protocol's user base.", cost: 'the $' + capital + ' stays in the position; smart-contract risk is real and no airdrop is promised', time: hold + ' days' },
      { text: 'Check ' + p.name + "'s own points or rewards page from its official link only; a real claim never asks you to pay or to reveal your seed phrase.", cost: 'nothing to check, and never pay to claim', time: '10 minutes' },
      { text: 'Log the wallet, dates, amounts and transaction hashes so you can repeat the position or unwind it cleanly.', cost: 'nothing but the log', time: '5 minutes' }
    ];
  }

  function el(tag, attrs) {
    var node = document.createElement(tag);
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        if (k === 'class') node.className = attrs[k];
        else if (k === 'text') node.textContent = attrs[k];
        else if (k === 'html') node.innerHTML = attrs[k];
        else if (k.slice(0, 2) === 'on') node.addEventListener(k.slice(2), attrs[k]);
        else if (attrs[k] !== null && attrs[k] !== undefined) node.setAttribute(k, attrs[k]);
      });
    }
    for (var i = 2; i < arguments.length; i++) {
      var child = arguments[i];
      if (child === null || child === undefined) continue;
      if (Array.isArray(child)) child.forEach(function (c) { if (c) node.appendChild(c); });
      else if (typeof child === 'string') node.appendChild(document.createTextNode(child));
      else node.appendChild(child);
    }
    return node;
  }

  function badge(row) {
    if (row.on_watchlist) return el('span', { class: 'badge wl', text: 'WATCHLIST' });
    if (row.off_list) return el('span', { class: 'badge off', text: 'OFF-LIST' });
    return el('span', { class: 'badge early', text: 'EARLY' });
  }
  var VERDICTS = ['Farm', 'Marginal', 'Skip'];
  function verdictOf(row) { return farmEconomics(row).verdict; }

  function filteredRows() {
    var q = state.q.trim().toLowerCase();
    var rows = ROWS.filter(function (r) {
      if (state.watchlistOnly && !r.on_watchlist) return false;
      if (state.category !== 'all' && r.category !== state.category) return false;
      if (state.chain !== 'all' && r.chains.indexOf(state.chain) < 0) return false;
      if (state.verdict !== 'all' && verdictOf(r) !== state.verdict) return false;
      if (q && r.name.toLowerCase().indexOf(q) < 0 && r.slug.toLowerCase().indexOf(q) < 0) return false;
      return true;
    });
    var key = state.sort;
    var dir = state.dir;
    rows.sort(function (a, b) {
      var av, bv;
      if (key === 'implied') { av = a.implied_value_usd; bv = b.implied_value_usd; }
      else if (key === 'tvl') { av = a.tvl_usd; bv = b.tvl_usd; }
      else if (key === 'growth') { av = a.change_7d === null ? -1e9 : a.change_7d; bv = b.change_7d === null ? -1e9 : b.change_7d; }
      else if (key === 'age') { av = a.age_days === null ? -1 : a.age_days; bv = b.age_days === null ? -1 : b.age_days; }
      else if (key === 'odds') { av = a.token_odds; bv = b.token_odds; }
      else if (key === 'launch') { av = launchOf(a); bv = launchOf(b); }
      else { av = a.rank; bv = b.rank; }
      if (av !== bv) return (av - bv) * dir;
      return a.slug < b.slug ? -1 : 1;
    });
    return rows;
  }

  function th(label, key) {
    var arrow = state.sort === key ? (state.dir === -1 ? ' \u25BC' : ' \u25B2') : '';
    return el('th', {
      class: 'sortable', text: label + arrow,
      onclick: function () {
        if (state.sort === key) state.dir = -state.dir;
        else { state.sort = key; state.dir = key === 'rank' ? 1 : -1; }
        render();
      }
    });
  }

  function boardTable() {
    var rows = filteredRows();
    var head = el('thead', null, el('tr', null,
      th('#', 'rank'),
      el('th', { class: 'left', text: 'Protocol' }),
      el('th', { class: 'left', text: 'Category' }),
      el('th', { class: 'left', text: 'Chains' }),
      th('TVL', 'tvl'),
      th('7d', 'growth'),
      th('Age', 'age'),
      th('Launch value', 'launch'),
      th('Odds', 'odds'),
      th('Implied value', 'implied'),
      el('th', { text: 'P25–P75' }),
      el('th', { text: 'Verdict' })
    ));
    var body = el('tbody');
    rows.forEach(function (r) {
      var v = verdictOf(r);
      var tr = el('tr', { class: state.selected === r.slug ? 'sel' : '', onclick: function () { openDetail(r.slug); } },
        el('td', { class: 'rankcell', text: String(r.rank) }),
        el('td', { class: 'left proto' }, el('span', { class: 'pname', text: r.name }), badge(r), el('span', { class: 'pslug', text: r.slug })),
        el('td', { class: 'left', text: r.category }),
        el('td', { class: 'left', text: r.chains.length > 1 ? r.chains[0] + ' +' + (r.chains.length - 1) : r.chains.join(', ') || 'n/a' }),
        el('td', { text: fmtUsd(r.tvl_usd) }),
        el('td', { class: r.change_7d !== null && r.change_7d < 0 ? 'neg' : 'pos', text: fmtPct(r.change_7d) }),
        el('td', { text: fmtAge(r.age_days) }),
        el('td', { text: fmtUsd(launchOf(r)) }),
        el('td', { text: Math.round(r.token_odds * 100) + '%' }),
        el('td', { class: 'implied', text: fmtUsd(r.implied_value_usd) }),
        el('td', { class: 'band', text: fmtUsd(r.p25_usd) + '–' + fmtUsd(r.p75_usd).slice(1) }),
        el('td', null, el('span', { class: 'verdict v-' + v.toLowerCase(), text: v }))
      );
      body.appendChild(tr);
    });
    var wrap = el('div', { class: 'table-wrap' }, el('table', { class: 'board' }, head, body));
    if (rows.length === 0) wrap.appendChild(el('div', { class: 'empty', text: 'No protocol matches these filters.' }));
    return wrap;
  }

  function liveTable() {
    var head = el('thead', null, el('tr', null,
      el('th', { class: 'left', text: 'Protocol' }),
      el('th', { class: 'left', text: 'Category' }),
      el('th', { class: 'left', text: 'Chains' }),
      el('th', { text: 'TVL' }),
      el('th', { text: 'Market cap' }),
      el('th', { text: 'mcap / TVL' }),
      el('th', { text: '7d change' })
    ));
    var body = el('tbody');
    LIVE.forEach(function (r) {
      body.appendChild(el('tr', null,
        el('td', { class: 'left proto' }, el('span', { class: 'pname', text: r.name }), el('span', { class: 'pslug', text: r.slug })),
        el('td', { class: 'left', text: r.category }),
        el('td', { class: 'left', text: r.chains.length > 2 ? r.chains.slice(0, 2).join(', ') + ' +' + (r.chains.length - 2) : r.chains.join(', ') || 'n/a' }),
        el('td', { text: fmtUsd(r.tvl_usd) }),
        el('td', { class: 'implied', text: fmtUsd(r.mcap_usd) }),
        el('td', { text: r.mcap_usd !== null && r.tvl_usd > 0 ? (r.mcap_usd / r.tvl_usd).toFixed(3) + 'x' : 'n/a' }),
        el('td', { class: r.change_7d !== null && r.change_7d < 0 ? 'neg' : 'pos', text: fmtPct(r.change_7d) })
      ));
    });
    return el('div', { class: 'table-wrap' }, el('table', { class: 'board' }, head, body));
  }

  function scatterSvg() {
    var W = 520, H = 300, padL = 46, padB = 30, padT = 12, padR = 10;
    var pts = DATA.scatter.map(function (s) { return { x: Math.log(s[0]), y: Math.log(s[1]) }; });
    var xs = pts.map(function (p) { return p.x; });
    var ys = pts.map(function (p) { return p.y; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs);
    var y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    var X = function (v) { return padL + (v - x0) / (x1 - x0) * (W - padL - padR); };
    var Y = function (v) { return H - padB - (v - y0) / (y1 - y0) * (H - padB - padT); };
    var svg = '<svg viewBox="0 0 ' + W + ' ' + H + '" class="scatter" role="img" aria-label="Market cap against TVL for live tokens, log scales, with the fitted curve">';
    svg += '<line x1="' + padL + '" y1="' + (H - padB) + '" x2="' + (W - padR) + '" y2="' + (H - padB) + '" class="axis"/>';
    svg += '<line x1="' + padL + '" y1="' + padT + '" x2="' + padL + '" y2="' + (H - padB) + '" class="axis"/>';
    var lineY0 = DATA.fit.intercept + DATA.fit.slope * x0;
    var lineY1 = DATA.fit.intercept + DATA.fit.slope * x1;
    svg += '<line x1="' + X(x0).toFixed(1) + '" y1="' + Y(lineY0).toFixed(1) + '" x2="' + X(x1).toFixed(1) + '" y2="' + Y(lineY1).toFixed(1) + '" class="fitline"/>';
    pts.forEach(function (p) { svg += '<circle cx="' + X(p.x).toFixed(1) + '" cy="' + Y(p.y).toFixed(1) + '" r="2.6" class="pt"/>'; });
    svg += '<text x="' + (W / 2) + '" y="' + (H - 6) + '" class="axlabel">ln TVL</text>';
    svg += '<text x="12" y="' + (H / 2) + '" class="axlabel" transform="rotate(-90 12 ' + (H / 2) + ')">ln market cap</text>';
    svg += '<text x="' + (W - padR - 150) + '" y="' + (padT + 12) + '" class="fitlabel">fitted: slope ' + DATA.fit.slope.toFixed(3) + '</text>';
    svg += '</svg>';
    return el('div', { class: 'scatter-wrap', html: svg });
  }

  function variantTable(title, variants, unit) {
    var head = el('thead', null, el('tr', null,
      el('th', { class: 'left', text: title }),
      el('th', { text: unit }),
      el('th', { text: '' })
    ));
    var body = el('tbody');
    variants.forEach(function (v) {
      body.appendChild(el('tr', { class: v.chosen ? 'chosen' : '' },
        el('td', { class: 'left', text: v.name }),
        el('td', { text: v.score.toFixed(4) }),
        el('td', { text: v.chosen ? 'kept' : 'dropped' })
      ));
    });
    return el('table', { class: 'cal' }, head, body);
  }

  function modelSection() {
    var v = DATA.validation;
    var baselines = el('table', { class: 'cal' },
      el('thead', null, el('tr', null, el('th', { class: 'left', text: 'Baseline (leave-one-out)' }), el('th', { text: 'Typical miss' }))),
      el('tbody', null, v.value_baselines.map(function (b) {
        return el('tr', null, el('td', { class: 'left', text: b.name }), el('td', { text: '\u00D7' + b.miss.toFixed(2) }));
      }))
    );
    var pricedCats = DATA.cats.filter(function (c) { return c[2] > 0; }).sort(function (a, b) { return b[2] - a[2]; });
    var catTable = el('table', { class: 'cal' },
      el('thead', null, el('tr', null,
        el('th', { class: 'left', text: 'Category' }), el('th', { text: 'Live n' }),
        el('th', { text: 'Effect' }), el('th', { text: 'Launch share' }))),
      el('tbody', null, pricedCats.map(function (c) {
        return el('tr', null,
          el('td', { class: 'left', text: c[0] }),
          el('td', { text: String(c[2]) }),
          el('td', { text: '\u00D7' + Math.exp(c[1]).toFixed(2) }),
          el('td', { text: Math.round(c[3] * 100) + '%' }));
      }))
    );
    return el('section', { class: 'model' },
      el('h2', { text: 'The value model' }),
      el('p', { class: 'formula', text: DATA.formula }),
      el('p', { class: 'note', text: 'Stage one is fitted on the snapshot\'s own ' + DATA.fit.sample_n + ' live tokens (market cap at least $1M, TVL at least $10M): ln market cap on ln TVL plus a ridge-shrunk category effect (lambda ' + DATA.fit.lambda + ', intercept and slope unshrunk). The fitted slope is ' + DATA.fit.slope.toFixed(3) + ' — the market prices size sub-linearly, so a flat multiple of TVL overstates large protocols. Stage two is a logistic fit over all 758 protocols; its terms were chosen by 10-fold Brier with a parsimony margin, and the table below shows every candidate. Intervals are predictive: 200 seeded bootstrap refits, each drawing one leave-one-out residual; on the live sample the P25–P75 band covers ' + Math.round(v.interval_coverage * 100) + '% of actual market caps (50% nominal). Implied value is this entry\'s claim, never a prediction that a token will launch.' }),
      el('div', { class: 'model-grid' },
        el('div', null, el('h3', { text: 'The fit: market cap vs TVL (live tokens)' }), scatterSvg(),
          el('p', { class: 'note', text: 'Each dot is a live token in the snapshot; the line is the fitted curve before category effects. Leave-one-out typical miss \u00D7' + v.value_loo_miss.toFixed(2) + ', walk-forward (fit on earlier-listed, test on later) \u00D7' + v.value_walkforward_miss.toFixed(2) + '.' })),
        el('div', null, el('h3', { text: 'Out-of-sample evidence: launch value' }),
          variantTable('Value variant', v.value_variants, 'LOO miss \u00D7'), baselines),
        el('div', null, el('h3', { text: 'Out-of-sample evidence: token odds' }),
          variantTable('Odds terms', v.odds_variants, '10-fold Brier'),
          el('p', { class: 'note', text: 'Base rate ' + Math.round(DATA.odds.base_rate * 100) + '% of protocols record a token; predicting the base rate for everyone scores Brier ' + v.odds_base_brier.toFixed(4) + '. The kept model scores ' + v.odds_cv_brier.toFixed(4) + ' out of sample. Terms that do not earn their place are dropped, and the table shows the ones that did not.' })),
        el('div', null, el('h3', { text: 'Category effects and launch shares' }), catTable,
          el('p', { class: 'note', text: 'Effect multiplies the curve for that category (shrunk toward 1 for thin categories). Launch share is the fraction of the category\'s protocols that already record a token.' }))
      )
    );
  }

  function ledgerStrip() {
    var total = DATA.ledger.reduce(function (s, g) { return s + g.count; }, 0);
    var parts = DATA.ledger.map(function (g) {
      return el('span', { class: 'ledger-item' }, el('b', { text: String(g.count) }), ' ' + g.group);
    });
    return el('div', { class: 'ledger' },
      el('span', { class: 'ledger-title', text: 'Protocol accounting (' + total + '):' }), parts);
  }

  function openDetail(slug) { state.selected = slug; render(); }
  function closeDetail() { state.selected = null; render(); }

  function detailDrawer() {
    var row = null;
    ROWS.forEach(function (r) { if (r.slug === state.selected) row = r; });
    if (!row) return null;
    var launch = launchOf(row);
    var odds = oddsOf(row);
    var recomputed = impliedOf(row);
    var agrees = recomputed === row.implied_value_usd;
    var eco = farmEconomics(row);
    var cat = DATA.cats[row.cat_idx];
    var peers = DATA.scatter.filter(function (s) { return s[2] === row.cat_idx; });
    var peerRatios = peers.map(function (s) { return s[1] / s[0]; }).sort(function (a, b) { return a - b; });
    var peerMedian = peerRatios.length ? peerRatios[Math.floor(peerRatios.length / 2)] : null;
    var steps = farmSteps(row, eco);
    var farm = el('ol', { class: 'farm' });
    steps.forEach(function (s) {
      farm.appendChild(el('li', null, s.text, el('span', { class: 'meta', text: 'Cost: ' + s.cost + ' \u00B7 Time: ' + s.time })));
    });
    var kv = el('dl', { class: 'kv' },
      el('dt', { text: 'Category' }), el('dd', { text: row.category }),
      el('dt', { text: 'Chains' }), el('dd', { text: row.chains.join(', ') || 'n/a' }),
      el('dt', { text: 'TVL' }), el('dd', { text: usd.format(row.tvl_usd) }),
      el('dt', { text: '7d TVL change' }), el('dd', { text: fmtPct(row.change_7d) }),
      el('dt', { text: 'Token-less age' }), el('dd', { text: fmtAge(row.age_days) }),
      el('dt', { text: 'Board group' }), el('dd', { text: row.on_watchlist ? 'watchlist (house floor)' : row.off_list ? 'off-list (above floor, house rule left it off)' : 'early radar (below floor)' }),
      el('dt', { text: 'Category peers' }), el('dd', { text: peers.length + ' live tokens in sample' + (peerMedian !== null ? ', median mcap/TVL ' + peerMedian.toFixed(3) + 'x' : '') })
    );
    var arith = el('div', { class: 'arith' },
      el('div', { text: 'Launch value: exp(' + DATA.fit.intercept.toFixed(3) + ' + ' + DATA.fit.slope.toFixed(3) + ' \u00D7 ln ' + fmtUsd(row.tvl_usd) + (cat[1] !== 0 ? ' + ' + cat[1].toFixed(3) + ' (' + row.category + ' effect)' : '') + ') = ' + usd.format(Math.round(launch)) }),
      el('div', { text: 'Token odds: ' + Math.round(odds * 100) + '% (kept terms: ' + DATA.odds.terms.join(', ') + ')' }),
      row.parent_discount !== null ? el('div', { text: 'Parent discount: \u00D7' + row.parent_discount + ' (same-brand family in the snapshot)' }) : null,
      el('div', null, '= ', el('span', { class: 'big', text: usd.format(row.implied_value_usd) }), ' implied value'),
      el('div', { text: 'Predictive band P25–P75: ' + fmtUsd(row.p25_usd) + '–' + fmtUsd(row.p75_usd) + ' \u00B7 bootstrap rank ' + row.rank_lo + '–' + row.rank_hi }),
      el('div', { class: agrees ? 'pos' : 'neg', text: agrees ? 'Page recomputation agrees with board.json.' : 'Page recomputation: ' + usd.format(recomputed) + ' (differs)' })
    );
    var verdictPanel = el('div', { class: 'verdict-panel v-' + eco.verdict.toLowerCase() },
      el('div', { class: 'verdict-head', text: 'Farm verdict: ' + eco.verdict }),
      el('div', { text: 'Deposit ' + usd.format(eco.deposit) + ' \u00B7 drop share ' + Math.round(state.drop * 100) + '% \u00B7 ' + eco.weeks + ' weeks' }),
      el('div', { text: 'Expected drop ' + usd.format(Math.round(eco.gross)) + ' \u2212 gas ' + usd.format(Math.round(eco.fees)) + ' \u2212 T-bill opportunity ' + usd.format(Math.round(eco.opportunity)) + ' = net ' + usd.format(Math.round(eco.net)) + ' (' + usd.format(Math.round(eco.perHour)) + '/hour)' }),
      el('div', { text: eco.exitTvl !== null ? 'Exit line: TVL below ' + fmtUsd(eco.exitTvl) + ' stops paying at this deposit.' : 'No exit line pays at this deposit size.' })
    );
    return el('aside', { class: 'drawer', role: 'dialog', 'aria-label': row.name + ' detail' },
      el('button', { class: 'close', text: '\u00D7', onclick: closeDetail, 'aria-label': 'Close detail' }),
      el('h3', { text: row.name }),
      el('div', { class: 'sub', text: '#' + row.rank + ' \u00B7 ' + row.slug + ' \u00B7 pre-token' }),
      el('h4', { text: 'Snapshot record' }), kv,
      el('h4', { text: 'Model arithmetic' }), arith,
      el('h4', { text: 'Farm verdict' }), verdictPanel,
      el('h4', { text: 'Farm plan' }), farm,
      el('div', { class: 'risk', text: 'Farming is not free money: capital sits in smart contracts, gas and time are spent either way, and no protocol owes anyone a token. Size positions so a zero outcome is survivable.' })
    );
  }

  function exportData(kind) {
    var rows = filteredRows();
    var text;
    if (kind === 'csv') {
      var head = 'rank,slug,name,category,tvl_usd,change_7d,age_days,launch_value_usd,token_odds,parent_discount,implied_value_usd,p25_usd,p75_usd,verdict';
      var lines = rows.map(function (r) {
        return [r.rank, r.slug, '"' + r.name.replace(/"/g, '""') + '"', '"' + r.category.replace(/"/g, '""') + '"', r.tvl_usd, r.change_7d === null ? '' : r.change_7d, r.age_days === null ? '' : r.age_days, Math.round(launchOf(r)), r.token_odds, r.parent_discount === null ? '' : r.parent_discount, r.implied_value_usd, r.p25_usd, r.p75_usd, verdictOf(r)].join(',');
      });
      text = head + '\n' + lines.join('\n') + '\n';
    } else {
      text = JSON.stringify(rows.map(function (r) {
        return { rank: r.rank, slug: r.slug, name: r.name, category: r.category, tvl_usd: r.tvl_usd, change_7d: r.change_7d, age_days: r.age_days, launch_value_usd: Math.round(launchOf(r)), token_odds: r.token_odds, parent_discount: r.parent_discount, implied_value_usd: r.implied_value_usd, p25_usd: r.p25_usd, p75_usd: r.p75_usd, verdict: verdictOf(r) };
      }), null, 1);
    }
    var blob = new Blob([text], { type: kind === 'csv' ? 'text/csv' : 'application/json' });
    var a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'token-radar-board.' + kind;
    a.click();
    URL.revokeObjectURL(a.href);
  }

  function render() {
    app.textContent = '';
    var totalTvl = ROWS.reduce(function (s, r) { return s + r.tvl_usd; }, 0);
    var matched = ROWS.filter(function (r) { return impliedOf(r) === r.implied_value_usd; }).length;
    var checksumOk = checksumOf(ROWS) === DATA.checksum;
    var watchlistCovered = ROWS.filter(function (r) { return r.on_watchlist; }).length;
    var masthead = el('header', { class: 'masthead' },
      el('div', null,
        el('h1', null, 'TOKEN RADAR', el('span', { class: 'dot', text: '.' })),
        el('p', { class: 'tagline', text: 'Protocols with no token yet, priced by a fitted launch curve times their odds of launching.' })
      ),
      el('div', { class: 'asof' },
        el('div', null, 'Snapshot as of ', el('b', { text: DATA.as_of })),
        el('div', { text: DATA.source }),
        el('div', null, 'Model ', el('b', { text: DATA.model_version }))
      )
    );
    var integrity = el('div', { class: 'integrity' },
      el('span', { class: matched === ROWS.length ? 'ok' : 'bad', text: 'Page recomputes ' + matched + '/' + ROWS.length + ' rows from the shipped coefficients' }),
      el('span', { class: checksumOk ? 'ok' : 'bad', text: 'board checksum ' + DATA.checksum + (checksumOk ? ' matches' : ' MISMATCH') }),
      el('span', { class: watchlistCovered === DATA.watchlist_size ? 'ok' : 'bad', text: 'watchlist ' + watchlistCovered + '/' + DATA.watchlist_size + ' covered' })
    );
    var stats = el('div', { class: 'stats' },
      el('div', { class: 'stat' }, el('div', { class: 'v', text: String(DATA.board_size) }), el('div', { class: 'k', text: 'Pre-token ranked' })),
      el('div', { class: 'stat' }, el('div', { class: 'v', text: String(DATA.watchlist_size) }), el('div', { class: 'k', text: 'On watchlist' })),
      el('div', { class: 'stat' }, el('div', { class: 'v', text: String(DATA.early_size) }), el('div', { class: 'k', text: 'Early radar' })),
      el('div', { class: 'stat' }, el('div', { class: 'v', text: String(DATA.off_list_size) }), el('div', { class: 'k', text: 'Off-list above floor' })),
      el('div', { class: 'stat' }, el('div', { class: 'v', text: String(DATA.live_size) }), el('div', { class: 'k', text: 'Live tokens set aside' })),
      el('div', { class: 'stat' }, el('div', { class: 'v', text: fmtUsd(totalTvl) }), el('div', { class: 'k', text: 'Board TVL' }))
    );
    var tabs = el('div', { class: 'tabs', role: 'tablist' },
      el('button', { role: 'tab', 'aria-selected': state.tab === 'pre-token' ? 'true' : 'false', text: 'Pre-token board (' + DATA.board_size + ')', onclick: function () { state.tab = 'pre-token'; render(); } }),
      el('button', { role: 'tab', 'aria-selected': state.tab === 'live' ? 'true' : 'false', text: 'Live tokens (' + DATA.live_size + ')', onclick: function () { state.tab = 'live'; render(); } })
    );

    var categories = ['all'];
    ROWS.forEach(function (r) { if (categories.indexOf(r.category) < 0) categories.push(r.category); });
    categories.sort(function (a, b) { return a === 'all' ? -1 : b === 'all' ? 1 : (a < b ? -1 : 1); });
    var chains = ['all'];
    ROWS.forEach(function (r) { r.chains.forEach(function (c) { if (chains.indexOf(c) < 0) chains.push(c); }); });
    chains.sort(function (a, b) { return a === 'all' ? -1 : b === 'all' ? 1 : (a < b ? -1 : 1); });

    var catSel = el('select', { 'aria-label': 'Category', onchange: function (e) { state.category = e.target.value; render(); } });
    categories.forEach(function (c) { catSel.appendChild(el('option', { value: c, text: c === 'all' ? 'All categories' : c, selected: state.category === c ? 'selected' : null })); });
    var chainSel = el('select', { 'aria-label': 'Chain', onchange: function (e) { state.chain = e.target.value; render(); } });
    chains.forEach(function (c) { chainSel.appendChild(el('option', { value: c, text: c === 'all' ? 'All chains' : c, selected: state.chain === c ? 'selected' : null })); });
    var verdictCounts = { Farm: 0, Marginal: 0, Skip: 0 };
    ROWS.forEach(function (r) { verdictCounts[verdictOf(r)]++; });
    var verdictSel = el('select', { 'aria-label': 'Verdict', onchange: function (e) { state.verdict = e.target.value; render(); } });
    ['all'].concat(VERDICTS).forEach(function (v) {
      verdictSel.appendChild(el('option', { value: v, text: v === 'all' ? 'All verdicts' : v + ' (' + verdictCounts[v] + ')', selected: state.verdict === v ? 'selected' : null }));
    });
    var depositSel = el('select', { 'aria-label': 'Deposit', onchange: function (e) { state.deposit = e.target.value; render(); } });
    [['tier', 'Deposit: by TVL tier'], ['1000', 'Deposit: $1,000'], ['2500', 'Deposit: $2,500'], ['5000', 'Deposit: $5,000'], ['10000', 'Deposit: $10,000']].forEach(function (o) {
      depositSel.appendChild(el('option', { value: o[0], text: o[1], selected: state.deposit === o[0] ? 'selected' : null }));
    });
    var dropSel = el('select', { 'aria-label': 'Drop share', onchange: function (e) { state.drop = Number(e.target.value); render(); } });
    [['0.02', 'Drop share: 2%'], ['0.05', 'Drop share: 5%'], ['0.10', 'Drop share: 10%']].forEach(function (o) {
      dropSel.appendChild(el('option', { value: o[0], text: o[1], selected: state.drop === Number(o[0]) ? 'selected' : null }));
    });
    var search = el('input', { type: 'search', placeholder: 'Search name or slug\u2026', value: state.q, 'aria-label': 'Search', oninput: function (e) { state.q = e.target.value; renderTableOnly(); } });
    var toggle = el('label', { class: 'toggle' }, el('input', { type: 'checkbox', checked: state.watchlistOnly ? 'checked' : null, onchange: function (e) { state.watchlistOnly = e.target.checked; render(); } }), 'Watchlist only');
    var count = el('span', { class: 'count', id: 'rowcount' });
    var exportCsv = el('button', { class: 'export', text: 'CSV', onclick: function () { exportData('csv'); } });
    var exportJson = el('button', { class: 'export', text: 'JSON', onclick: function () { exportData('json'); } });
    var controls = el('div', { class: 'controls' }, search, catSel, chainSel, verdictSel, depositSel, dropSel, toggle, exportCsv, exportJson, count);

    var tableSlot = el('div', { id: 'tableslot' });
    var footer = el('footer', null,
      el('div', { text: 'Method: the board ranks the house watchlist plus every rankable pre-token protocol (no recorded token, not an exchange product, not a versioned pool, not a wrapped, staked or bridged product of a token that already trades), below and above the $50M floor; the watchlist is the floor, never the ceiling. Above-floor off-list rows carry a stated parent discount when a same-brand sibling sits in the snapshot. Live-token protocols are set aside with the market\'s own values. Farm verdicts price a deposit\'s share of a drop against gas and T-bill opportunity cost at the assumptions shown; change the deposit or drop share and every verdict recomputes. Nothing here is financial advice.' })
    );

    app.appendChild(masthead);
    app.appendChild(integrity);
    app.appendChild(stats);
    app.appendChild(ledgerStrip());
    app.appendChild(tabs);
    if (state.tab === 'pre-token') {
      app.appendChild(controls);
      app.appendChild(tableSlot);
      renderTableOnly();
    } else {
      app.appendChild(liveTable());
    }
    app.appendChild(modelSection());
    app.appendChild(footer);
    var drawer = detailDrawer();
    if (drawer) app.appendChild(drawer);
    app.setAttribute('aria-busy', 'false');
  }

  function renderTableOnly() {
    var slot = document.getElementById('tableslot');
    if (!slot) return;
    slot.textContent = '';
    slot.appendChild(boardTable());
    var count = document.getElementById('rowcount');
    if (count) count.textContent = filteredRows().length + ' of ' + DATA.board_size + ' protocols';
  }

  // Deep links for shared views (and the entry's own screenshots):
  // #detail=<slug>, #cat=<category>, #verdict=<Farm|Marginal|Skip>, #tab=live.
  function applyHash() {
    var h = window.location.hash.replace(/^#/, '');
    h.split('&').forEach(function (part) {
      var kv = part.split('=');
      if (kv[0] === 'detail' && kv[1]) state.selected = decodeURIComponent(kv[1]);
      if (kv[0] === 'cat' && kv[1]) state.category = decodeURIComponent(kv[1]);
      if (kv[0] === 'verdict' && kv[1]) state.verdict = decodeURIComponent(kv[1]);
      if (kv[0] === 'tab' && kv[1] === 'live') state.tab = 'live';
    });
  }
  applyHash();
  render();
})();
