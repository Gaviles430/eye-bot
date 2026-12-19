/* Backtest v2: replays your model on past settled Kalshi 15m markets using Coinbase 1m candles AND Kalshi per-minute prices.
   Open /api/history?asset=btc (or bnb). Options: &n=60 windows (max 150), &json=1 raw JSON, &dbg=1 show raw Kalshi price sample.
   Compares: buy-the-leader, your model, your model with late-expiry shrink. All net of Kalshi taker fees. */
const KA='https://api.elections.kalshi.com/trade-api/v2',CB='https://api.exchange.coinbase.com';
const SER={btc:['KXBTC15M','BTC-USD'],bnb:['KXBNB15M','BNB-USD']};
const BK=[600,420,300,180,120,60],ENTRY=[600,420,300,180,120],VMS=[1,1.3,1.6,2],VM=1.3;
const j=async(u,t=7000)=>{const c=new AbortController(),id=setTimeout(()=>c.abort(),t);
 try{const r=await fetch(u,{headers:{'User-Agent':'money-printer','Accept':'application/json'},signal:c.signal});
  if(!r.ok)throw new Error(u.split('?')[0].split('/').slice(-2).join('/')+' '+r.status);return await r.json()}
 finally{clearTimeout(id)}};
const erf=x=>{const s=Math.sign(x);x=Math.abs(x);const t=1/(1+.3275911*x);return s*(1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-.284496736)*t+.254829592)*t*Math.exp(-x*x))};
const Phi=z=>.5*(1+erf(z/Math.SQRT2));
const feeU=c=>.07*c*(1-c),feeW=c=>Math.ceil(7*c*(1-c)-1e-9)/100;
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:NaN;
const f3=x=>isNaN(x)?'–':x.toFixed(3),pc=x=>isNaN(x)?'–':(x*100).toFixed(0)+'%',cents=x=>isNaN(x)?'–':(x>=0?'+':'')+(x*100).toFixed(2)+'¢';
function tstat(a){if(a.length<3)return NaN;const m=mean(a),s=Math.sqrt(a.reduce((x,y)=>x+(y-m)**2,0)/(a.length-1));return s>0?m/(s/Math.sqrt(a.length)):NaN}
async function pool(items,k,fn){const out=new Array(items.length);let i=0;await Promise.all(Array.from({length:k},async()=>{while(i<items.length){const x=i++;try{out[x]=await fn(items[x])}catch(e){out[x]=null}}}));return out}

async function settled(series,want){
 const out=[];let cur='';
 for(let i=0;i<8&&out.length<want;i++){
  const r=await j(`${KA}/markets?series_ticker=${series}&status=settled&limit=200${cur?'&cursor='+encodeURIComponent(cur):''}`);
  const ms=r.markets||[];
  ms.forEach(m=>{const K=+(m.floor_strike??m.cap_strike);if((m.result==='yes'||m.result==='no')&&K>0&&m.close_time)out.push({ticker:m.ticker,K,close:Date.parse(m.close_time),y:m.result==='yes'?1:0})});
  cur=r.cursor;if(!cur||!ms.length)break}
 return out.sort((a,b)=>b.close-a.close).slice(0,want)
}
async function candles(cb,from,to){
 const map=new Map(),step=290*60e3,jobs=[];
 for(let s=from;s<to;s+=step)jobs.push([s,Math.min(s+step,to)]);
 await Promise.all(jobs.map(async([s,e])=>{try{
  const r=await j(`${CB}/products/${cb}/candles?granularity=60&start=${new Date(s).toISOString()}&end=${new Date(e).toISOString()}`);
  r.forEach(c=>map.set(c[0],c[4]))}catch(x){}}));
 return map
}
/* Kalshi per-minute quotes for one market: Map(end_period_ts seconds -> {ya, yb}) */
const pv=o=>{if(!o)return null;const d=o.close_dollars!=null?+o.close_dollars:o.close!=null?+o.close/100:null;return d!=null&&!isNaN(d)?d:null};
async function quotes(series,m){
 const s=Math.floor(m.close/1e3)-15*60-60,e=Math.floor(m.close/1e3);
 const r=await j(`${KA}/series/${series}/markets/${m.ticker}/candlesticks?start_ts=${s}&end_ts=${e}&period_interval=1`);
 const mp=new Map();
 (r.candlesticks||[]).forEach(c=>{const ya=pv(c.yes_ask),yb=pv(c.yes_bid);if(ya!=null&&yb!=null&&ya>0&&ya<=1)mp.set(c.end_period_ts,{ya,yb})});
 return{mp,raw:r}
}
function closes(map,t){
 const end=t/6e4-1,arr=[];let last=null,miss=0;
 for(let k=30;k>=0;k--){let v=map.get((end-k)*60);if(v==null){miss++;v=last}if(v!=null){arr.push(v);last=v}}
 return miss>6||arr.length<20?null:arr
}
function model(cl,K,T,vm){
 const sp=cl[cl.length-1],r=[];for(let i=1;i<cl.length;i++)r.push(Math.log(cl[i]/cl[i-1]));
 const m=r.reduce((a,b)=>a+b,0)/r.length,sg=Math.sqrt(r.reduce((a,b)=>a+(b-m)**2,0)/(r.length-1))/Math.sqrt(60);
 const sd=Math.max(sp*sg*vm*Math.sqrt(Math.max(T-60,0)+Math.min(T,60)/3),sp*sg*4);
 return Phi((sp-K)/sd)
}
/* the bot's entry rule: best side by edge after fee, edge 4-20c, price 10-88c */
function pick(p,ya,na){
 const ey=p-ya-feeU(ya),en=(1-p)-na-feeU(na),yes=ey>=en,edge=Math.max(ey,en),price=yes?ya:na;
 return edge>=.04&&edge<=.20&&price>=.10&&price<=.88?{yes,price}:null
}
const settle=(t,y)=>{const win=t.yes?y===1:y===0,g=win?1-t.price:-t.price;return{win,gross:g,u:g-feeU(t.price),w:g-feeW(t.price),price:t.price}};
const sumr=x=>({n:x.length,price:mean(x.map(r=>r.price)),win:mean(x.map(r=>r.win?1:0)),gross:mean(x.map(r=>r.gross)),u:mean(x.map(r=>r.u)),w:mean(x.map(r=>r.w)),t:tstat(x.map(r=>r.u))});
const line=(lab,s)=>`${lab}: n=${s.n}  avg price ${isNaN(s.price)?'–':(s.price*100).toFixed(0)+'¢'}  won ${pc(s.win)}  before fee ${cents(s.gross)}  net ${cents(s.u)} (whole-cent fee ${cents(s.w)})  t=${isNaN(s.t)?'–':s.t.toFixed(1)}`;

export default async function handler(req,res){
 try{
  const a=SER[req.query.asset]?req.query.asset:'btc',[series,cb]=SER[a],n=Math.min(150,Math.max(20,+req.query.n||60));
  const ms=await settled(series,n);
  if(ms.length<10)throw new Error('only '+ms.length+' settled markets returned for '+series);
  const from=Math.min(...ms.map(m=>m.close))-15*6e4-32*6e4,to=Math.max(...ms.map(m=>m.close));
  const [map,qs]=await Promise.all([candles(cb,from,to),pool(ms,6,m=>quotes(series,m))]);
  const rows=[];let withQ=0;
  ms.forEach((m,i)=>{const Q=qs[i]&&qs[i].mp;if(Q&&Q.size)withQ++;
   for(const T of BK){const cl=closes(map,m.close-T*1e3);if(!cl)continue;
    const q=Q&&Q.get((m.close-T*1e3)/1e3),ps=VMS.map(vm=>model(cl,m.K,T,vm));
    rows.push({i,T,y:m.y,close:m.close,ps,ya:q?q.ya:null,yb:q?q.yb:null})}});
  const iv=VMS.indexOf(VM),priced=rows.filter(r=>r.ya!=null);
  const byT=BK.map(T=>{const x=rows.filter(r=>r.T===T),xp=priced.filter(r=>r.T===T);
   return{T,n:x.length,yes:mean(x.map(r=>r.y)),vm:VMS.map((vm,k)=>({vm,brier:mean(x.map(r=>(r.ps[k]-r.y)**2)),bias:mean(x.map(r=>r.ps[k]-r.y))})),
    mkt:mean(xp.map(r=>(((r.ya+r.yb)/2)-r.y)**2)),mod:mean(xp.map(r=>(r.ps[iv]-r.y)**2))}});
  const leaderByT=BK.map(T=>{const x=priced.filter(r=>r.T===T).map(r=>{const na=1-r.yb,yes=r.ya>=na,price=yes?r.ya:na;return price>0&&price<1?settle({yes,price},r.y):null}).filter(Boolean);return{T,s:sumr(x)}});
  /* one entry per market, first allowed time that passes the bot's rule */
  const run=shrink=>{const out=[];for(let i=0;i<ms.length;i++){for(const T of ENTRY){const r=priced.find(z=>z.i===i&&z.T===T);if(!r)continue;
    const na=1-r.yb,mid=(r.ya+r.yb)/2,p=r.ps[iv],pp=shrink&&T<200?.5*p+.5*mid:p,t=pick(pp,r.ya,na);
    if(t){out.push(settle(t,r.y));break}}}return out};
  const mA=run(false),mB=run(true),first=qs.find(x=>x&&x.raw);
  const out={asset:a,markets:ms.length,withQuotes:withQ,byT,leaderByT:leaderByT.map(l=>({T:l.T,...l.s})),model:sumr(mA),modelShrink:sumr(mB)};
  if(req.query.json){res.setHeader('Cache-Control','no-store');return res.status(200).json(out)}
  const L=[`BACKTEST ${a.toUpperCase()} · ${ms.length} settled windows · ${withQ} with Kalshi price data`,
   `${new Date(Math.min(...ms.map(m=>m.close))).toISOString().slice(0,16)} to ${new Date(to).toISOString().slice(0,16)} UTC`,''];
  if(!withQ){L.push('No Kalshi price data came back, so only the model check below ran.','Add &dbg=1 to see what Kalshi returned and send it to Claude.','')}
  else{
   L.push('1) BUY THE LEADER at the ask, held to close (the benchmark to beat). Net = after Kalshi taker fee.');
   leaderByT.forEach(l=>L.push(line(`  ${l.T}s left`,l.s)));
   L.push('','2) YOUR MODEL, bot rules (edge 4-20c, price 10-88c, one entry per window, last entry at 120s):',line('  model',sumr(mA)),line('  model + late shrink',sumr(mB)),
    '  (compare these against the leader rows above)','');
   L.push('3) Probability error vs outcome (lower = better), model at vol x1.3 vs market midpoint:');
   byT.forEach(b=>L.push(`  ${b.T}s: model ${f3(b.mod)}  market ${f3(b.mkt)}`));L.push('')}
  L.push('MODEL CALIBRATION by time left (0.250 = coin flip; bias = model UP% minus actual):');
  byT.forEach(b=>{const best=b.vm.reduce((p,c)=>c.brier<p.brier?c:p);
   L.push(`  ${b.T}s n=${b.n} UP ${pc(b.yes)} | best vol x${best.vm} | x1.3 err ${f3(b.vm[iv].brier)} bias ${(b.vm[iv].bias>=0?'+':'')+(b.vm[iv].bias*100).toFixed(1)}%`)});
  L.push('','READING IT: a strategy only has an edge if its net is positive AND t is above about 2 over many windows. If the model rows are not clearly better than the leader rows, the model adds nothing yet.',
   'Replay uses minute-aligned times and Coinbase prices, so it differs a little from the live bot. Fees use Kalshi 0.07*p*(1-p).');
  if(req.query.dbg&&first)L.push('','DEBUG first Kalshi response: '+JSON.stringify(first.raw).slice(0,700));
  res.setHeader('Content-Type','text/plain; charset=utf-8');res.setHeader('Cache-Control','no-store');
  res.status(200).send(L.join('\n'));
 }catch(e){res.status(200).setHeader('Content-Type','text/plain').send('ERROR: '+String(e.message||e))}
}
