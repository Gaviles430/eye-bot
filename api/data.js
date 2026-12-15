// Vercel serverless function: one call returns market, spot, 1m candles, recent results.
const H = { 'User-Agent': 'eye-bot/1.0' };
const j = (u) => fetch(u, { headers: H }).then((r) => r.json());
const px = (m, k) => (m[k + '_dollars'] != null ? +m[k + '_dollars'] : m[k] != null ? m[k] / 100 : null);

export default async function handler(req, res) {
  try {
    const [open, settled, tick, candles] = await Promise.all([
      j('https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&status=open&limit=10'),
      j('https://api.elections.kalshi.com/trade-api/v2/markets?series_ticker=KXBTC15M&status=settled&limit=30'),
      j('https://api.exchange.coinbase.com/products/BTC-USD/ticker'),
      j('https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60'),
    ]);
    const m = (open.markets || []).sort((a, b) => new Date(a.close_time) - new Date(b.close_time))[0];
    const market = m && {
      ticker: m.ticker,
      strike: +m.floor_strike,
      close: m.close_time,
      yesAsk: px(m, 'yes_ask'), yesBid: px(m, 'yes_bid'),
      noAsk: px(m, 'no_ask'), noBid: px(m, 'no_bid'),
    };
    const results = {};
    (settled.markets || []).forEach((s) => (results[s.ticker] = s.result));
    const closes = (Array.isArray(candles) ? candles : []).slice(0, 31).map((c) => c[4]).reverse();
    res.setHeader('Cache-Control', 'no-store');
    res.status(200).json({ market, spot: +tick.price, closes, results, now: Date.now() });
  } catch (e) {
    res.status(500).json({ error: String(e) });
  }
}
