/* Backtest: replays the bot's model on past settled Kalshi 15m markets using Coinbase 1m candles.
   Open  /api/history?asset=btc  (or bnb)  on your site. Add &n=200 for more windows, &json=1 for raw JSON.
   Model-only: scores the model against what actually happened. No Kalshi price history is used. */
const KA='https://api.elections.kalshi.com/trade-api/v2',CB='https://api.exchange.coinbase.com';
const SER={btc:['KXBTC15M','BTC-USD'],bnb:['KXBNB15M','BNB-USD']};
const BK=[600,420,300,180,120,60],VMS=[1,1.3,1.6,2];
const j=async(u,t=7000)=>{const c=new AbortController(),id=setTimeout(()=>c.abort(),t);
 try{const r=await fetch(u,{headers:{'User-Agent':'money-printer','Accept':'application/json'},signal:c.signal});
  if(!r.ok)throw new Error(u.split('?')[0].split('/').slice(-2).join('/')+' '+r.status);return await r.json()}
 finally{clearTimeout(id)}};
const erf=x=>{const s=Math.sign(x);x=Math.abs(x);const t=1/(1+.3275911*x);return s*(1-(((((1.061405429*t-1.453152027)*t)+1.421413741)*t-.284496736)*t+.254829592)*t*Math.exp(-x*x))};
const Phi=z=>.5*(1+erf(z/Math.SQRT2));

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
/* closes of the 31 one-minute candles ending at time t (t is minute-aligned), oldest first */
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
const mean=a=>a.length?a.reduce((x,y)=>x+y,0)/a.length:NaN;
const f3=x=>isNaN(x)?'–':x.toFixed(3),pc=x=>isNaN(x)?'–':(x*100).toFixed(0)+'%';

export default async function handler(req,res){
 try{
  const a=SER[req.query.asset]?req.query.asset:'btc',[series,cb]=SER[a],n=Math.min(300,Math.max(20,+req.query.n||100));
  const ms=await settled(series,n);
  if(ms.length<10)throw new Error('only '+ms.length+' settled markets returned for '+series);
  const from=Math.min(...ms.map(m=>m.close))-15*6e4-32*6e4,to=Math.max(...ms.map(m=>m.close));
  const map=await candles(cb,from,to);
  const rows=[];
  for(const m of ms)for(const T of BK){
   const cl=closes(map,m.close-T*1e3);if(!cl)continue;
   rows.push({T,y:m.y,close:m.close,ps:VMS.map(vm=>model(cl,m.K,T,vm))})}
  const byT=BK.map(T=>{const x=rows.filter(r=>r.T===T);
   return{T,n:x.length,yes:mean(x.map(r=>r.y)),
    vm:VMS.map((vm,i)=>({vm,brier:mean(x.map(r=>(r.ps[i]-r.y)**2)),bias:mean(x.map(r=>r.ps[i]-r.y))}))}});
  const i13=VMS.indexOf(1.3),bins=[[0,.2],[.2,.4],[.4,.6],[.6,.8],[.8,1.01]].map(([lo,hi])=>{
   const x=rows.filter(r=>r.T<=180&&r.ps[i13]>=lo&&r.ps[i13]<hi);
   return{lo,hi:Math.min(hi,1),n:x.length,said:mean(x.map(r=>r.ps[i13])),happened:mean(x.map(r=>r.y))}});
  const hrs=[0,6,12,18].map(h=>{const x=rows.filter(r=>r.T===300&&Math.floor(new Date(r.close).getUTCHours()/6)*6===h);
   return{h,n:x.length,bias:mean(x.map(r=>r.ps[i13]-r.y))}});
  const out={asset:a,markets:ms.length,from:new Date(Math.min(...ms.map(m=>m.close))).toISOString(),to:new Date(to).toISOString(),byT,bins,hrs};
  if(req.query.json){res.setHeader('Cache-Control','no-store');return res.status(200).json(out)}
  const L=[];
  L.push(`BACKTEST ${a.toUpperCase()} · ${ms.length} settled windows`,`${out.from.slice(0,16)} to ${out.to.slice(0,16)} UTC`,'',
   'Brier error by time left (lower = better, 0.250 = coin flip).','Bias = model UP% minus actual UP% (positive = model too bullish).','');
  byT.forEach(b=>{L.push(`T=${b.T}s  n=${b.n}  UP rate ${pc(b.yes)}`);
   b.vm.forEach(v=>L.push(`   vol x${v.vm}: err ${f3(v.brier)}  bias ${(v.bias*100>=0?'+':'')+(v.bias*100).toFixed(1)}%`));
   const best=b.vm.reduce((p,c)=>c.brier<p.brier?c:p);L.push(`   best: x${best.vm}`)});
  L.push('','Calibration, T<=180s, vol x1.3 (said vs happened):');
  bins.forEach(b=>L.push(`   model ${Math.round(b.lo*100)}-${Math.round(b.hi*100)}%: said ${pc(b.said)}, UP happened ${pc(b.happened)} (n=${b.n})`));
  L.push('','Bias at T=300s by UTC time of close:');
  hrs.forEach(h=>L.push(`   ${String(h.h).padStart(2,'0')}-${String(h.h+6).padStart(2,'0')}h: n=${h.n} bias ${isNaN(h.bias)?'–':(h.bias>=0?'+':'')+(h.bias*100).toFixed(1)+'%'}`));
  L.push('','Replay uses minute-aligned times (60/120s instead of 90s) and Coinbase closes, so it differs slightly from the live bot.');
  res.setHeader('Content-Type','text/plain; charset=utf-8');res.setHeader('Cache-Control','no-store');
  res.status(200).send(L.join('\n'));
 }catch(e){res.status(200).setHeader('Content-Type','text/plain').send('ERROR: '+String(e.message||e))}
}
