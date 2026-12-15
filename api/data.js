// ?full=1 adds candles + settled results; plain call is a fast price/market check.
const H = { 'User-Agent': 'eye-bot/1.0' };
const j = (u) => fetch(u, { headers: H }).then((r) => r.json());
const px = (m, k) => (m[k + '_dollars'] != null ? +m[k + '_dollars'] : m[k] != null ? m[k] / 100 : null);
const KU = 'https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M';
const CB = 'https://api.exchange.coinbase.com/products/BTC-USD/';
const fix = (c) => (Array.isArray(c) ? c.slice(0, 80).reverse().map(([t, l, h, o, cl]) => [t * 1000, o, h, l, cl]) : []);

export default async function handler(req, res) {
  try {
    const full = req.query.full === '1';
    const [open, tick, ...x] = await Promise.all([
      j(KU + '&status=open&limit=10'), j(CB + 'ticker'),
      ...(full ? [j(KU + '&status=settled&limit=30'), j(CB + 'candles?granularity=60'), j(CB + 'candles?granularity=300'), j(CB + 'candles?granularity=900')] : []),
    ]);
    const m = (open.markets || []).sort((a, b) => new Date(a.close_time) - new Date(b.close_time))[0];
    const out = {
      now: Date.now(), spot: +tick.price,
      market: m && { ticker: m.ticker, strike: +m.floor_strike, close: m.close_time, yesAsk: px(m, 'yes_ask'), noAsk: px(m, 'no_ask') },
    };
    if (full) {
      out.results = {};
      (x[0].markets || []).forEach((s) => (out.results[s.ticker] = s.result));
      out.candles = { '1m': fix(x[1]), '5m': fix(x[2]), '15m': fix(x[3]) };
    }
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json(out);
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
