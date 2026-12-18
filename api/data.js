const KA='https://api.elections.kalshi.com/trade-api/v2',CB='https://api.exchange.coinbase.com',HM='https://hermes.pyth.network',BM='https://benchmarks.pyth.network';
/* k = Kalshi series tickers to try in order (first one with open markets wins and is remembered).
   cb = Coinbase product. py = Pyth price feed id + Pyth Benchmarks symbol (gold and silver).
   If silver or gold ever stop working, check these ids and tickers first. */
const CFG={
 btc:{k:['KXBTC15M'],cb:'BTC-USD'},
 bnb:{k:['KXBNB15M'],cb:'BNB-USD'},
 gold:{k:['KXGOLD15M'],py:{id:'765d2ba906dbc32ca17cc11f5310a89e9ee1f6420508c63861f2f8ba4ee34bb2',sym:'Metal.XAU/USD'}},
 silver:{k:['KXSILVER15M','KXSLVR15M','KXXAG15M'],py:{id:'f2fb02c32b055c805e7238d628e5e9dadef274376114eb1f012337cabe93871e',sym:'Metal.XAG/USD'}}
};
const j=async(u,t=6000)=>{const c=new AbortController(),id=setTimeout(()=>c.abort(),t);
 try{const r=await fetch(u,{headers:{'User-Agent':'money-printer','Accept':'application/json'},signal:c.signal});
  if(!r.ok)throw new Error(u.split('?')[0].split('/').slice(-2).join('/')+' '+r.status);return await r.json()}
 finally{clearTimeout(id)}};
const jr=async u=>{try{return await j(u)}catch(e){return await j(u)}};
const px=(m,k)=>m[k+'_dollars']!=null?+m[k+'_dollars']:m[k]!=null?m[k]/100:null;
const cd=r=>r.map(x=>[x[0]*1e3,x[3],x[2],x[1],x[4]]).sort((a,b)=>a[0]-b[0]).slice(-90);
const memo=new Map(),cached=async(key,ttl,fn)=>{const h=memo.get(key);if(h&&Date.now()-h.t<ttl)return h.v;const v=await fn();memo.set(key,{t:Date.now(),v});return v};
const found={};
async function openMarkets(a){
 const list=found[a]?[found[a]]:CFG[a].k;
 for(const s of list){try{const r=await jr(`${KA}/markets?series_ticker=${s}&status=open&limit=10`);if((r.markets||[]).length){found[a]=s;return{s,m:r.markets}}}catch(e){}}
 return{s:list[0],m:[]}
}
async function pyCandles(py,res){
 const to=Math.floor(Date.now()/1e3),from=to-res*60*95;
 const r=await jr(`${BM}/v1/shims/tradingview/history?symbol=${encodeURIComponent(py.sym)}&resolution=${res}&from=${from}&to=${to}`);
 if(!r||r.s!=='ok'||!r.t)return[];
 return r.t.map((t,i)=>[t*1e3,r.o[i],r.h[i],r.l[i],r.c[i]]).slice(-90)
}
async function pySpot(py){
 try{const r=await jr(`${HM}/v2/updates/price/latest?ids[]=${py.id}&parsed=true`),q=r.parsed[0].price,v=+q.price*Math.pow(10,q.expo);if(v>0)return{v,ts:q.publish_time*1e3}}catch(e){}
 try{const c=await cached('pc1:'+py.sym,10000,()=>pyCandles(py,1)),l=c[c.length-1];if(l&&l[4]>0)return{v:l[4],ts:l[0]+6e4}}catch(e){}
 return null
}
async function spot(a){
 const C=CFG[a];
 if(C.cb){const tk=await jr(`${CB}/products/${C.cb}/ticker`),v=+tk.price;if(!(v>0))throw new Error('no '+a+' price');return{v,ts:Date.now()}}
 const s=await pySpot(C.py);if(!s)throw new Error(a+' price feed down');return s
}
/* Kalshi metals settle on a 1-minute Pyth candle close at the window start. Use it when Kalshi has not published a strike number. */
async function pyStrike(py,closeIso){
 const open=Date.parse(closeIso)-9e5,want=Math.floor(open/1e3)-60,to=Math.floor(open/1e3)+120,from=to-600;
 try{const r=await jr(`${BM}/v1/shims/tradingview/history?symbol=${encodeURIComponent(py.sym)}&resolution=1&from=${from}&to=${to}`);
  if(r&&r.s==='ok'&&r.t&&r.t.length){let b=-1;r.t.forEach((t,i)=>{if(t<=want)b=i});if(b>=0&&r.c[b]>0)return +r.c[b]}}catch(e){}
 return NaN
}
async function strikeOf(o,py){
 let K=+(o.floor_strike??o.cap_strike);
 if(K>0)return K;
 const m=/at least\s+\$?([\d,]+(?:\.\d+)?)/i.exec(o.rules_primary||'');if(m&&+m[1].replace(/,/g,'')>0)return +m[1].replace(/,/g,'');
 if(py&&o.close_time)return await pyStrike(py,o.close_time);
 return NaN
}
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 try{
  const a=CFG[req.query.asset]?req.query.asset:'btc',C=CFG[a],py=C.py;
  const [sp,mk]=await Promise.all([spot(a),cached('m:'+a,1200,()=>openMarkets(a))]);
  const o=(mk.m||[]).sort((x,y)=>new Date(x.close_time)-new Date(y.close_time))[0];
  let market=null;
  if(o){const K=await strikeOf(o,py);if(K>0)market={ticker:o.ticker,strike:K,close:o.close_time,yesAsk:px(o,'yes_ask'),noAsk:px(o,'no_ask')}}
  const out={now:Date.now(),asset:a,spot:sp.v,spotTs:sp.ts,market};
  if(req.query.debug)out.dbg={series:mk.s,open:(mk.m||[]).length,tried:C.k};
  if(req.query.full){
   const [cn,st]=await Promise.all([
    cached('c:'+a,15000,async()=>{
     if(C.cb){const g=await Promise.all([60,300,900].map(x=>jr(`${CB}/products/${C.cb}/candles?granularity=${x}`)));return{'1m':cd(g[0]),'5m':cd(g[1]),'15m':cd(g[2])}}
     const g=await Promise.all([1,5,15].map(x=>pyCandles(py,x).catch(()=>[])));return{'1m':g[0],'5m':g[1],'15m':g[2]}}).catch(()=>null),
    cached('r:'+a,15000,()=>jr(`${KA}/markets?series_ticker=${found[a]||C.k[0]}&status=settled&limit=100`)).catch(()=>({markets:[]}))
   ]);
   if(cn)out.candles=cn;
   out.results=Object.fromEntries((st.markets||[]).filter(m=>m.result==='yes'||m.result==='no').map(m=>[m.ticker,m.result]));
  }
  res.status(200).json(out);
 }catch(e){res.status(200).json({error:String(e.message||e)})}
}
