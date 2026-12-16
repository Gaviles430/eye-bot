const KA='https://api.elections.kalshi.com/trade-api/v2',CB='https://api.exchange.coinbase.com';
const CFG={btc:{s:'KXBTC15M',p:'BTC-USD'},bnb:{s:'KXBNB15M',p:'BNB-USD'}};
const j=async u=>{const r=await fetch(u,{headers:{'User-Agent':'money-printer','Accept':'application/json'}});if(!r.ok)throw new Error(u.split('?')[0].split('/').slice(-2).join('/')+' '+r.status);return r.json()};
const px=(m,k)=>m[k+'_dollars']!=null?+m[k+'_dollars']:m[k]!=null?m[k]/100:null;
const cd=r=>r.map(x=>[x[0]*1e3,x[3],x[2],x[1],x[4]]).sort((a,b)=>a[0]-b[0]).slice(-90);
export default async function handler(req,res){
 res.setHeader('Cache-Control','no-store');
 try{
  const a=req.query.asset==='bnb'?'bnb':'btc',{s,p}=CFG[a];
  const [tk,mk]=await Promise.all([j(`${CB}/products/${p}/ticker`),j(`${KA}/markets?series_ticker=${s}&status=open&limit=10`)]);
  const o=(mk.markets||[]).sort((x,y)=>new Date(x.close_time)-new Date(y.close_time))[0];
  const out={now:Date.now(),asset:a,spot:+tk.price,market:o?{ticker:o.ticker,strike:+(o.floor_strike??o.cap_strike),close:o.close_time,yesAsk:px(o,'yes_ask'),noAsk:px(o,'no_ask')}:null};
  if(req.query.full){
   const [c1,c5,c15,st]=await Promise.all([...[60,300,900].map(g=>j(`${CB}/products/${p}/candles?granularity=${g}`)),j(`${KA}/markets?series_ticker=${s}&status=settled&limit=40`)]);
   out.candles={'1m':cd(c1),'5m':cd(c5),'15m':cd(c15)};
   out.results=Object.fromEntries((st.markets||[]).filter(m=>m.result==='yes'||m.result==='no').map(m=>[m.ticker,m.result]));
  }
  res.status(200).json(out);
 }catch(e){res.status(200).json({error:String(e.message||e)})}
}
