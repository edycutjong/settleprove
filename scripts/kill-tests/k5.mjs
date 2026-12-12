import { call, hex, pad32 } from './rpc.mjs';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B', APP='0x8C8bd92385A2945B1C9Dc3e6E33b4b24E09c0983';
const B='0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910';
const data='0xa444f5e9'+'0'.repeat(63)+'1';
const base={from:B,to:APP,data,value:'0x0',maxFeePerGas:hex(1000000000),maxPriorityFeePerGas:'0x0'};
const show=(l,r)=>console.log(l, r.error?('ERR '+JSON.stringify(r.error).slice(0,200)):r.result);
show('estimateGas with payer',await call('eth_estimateGas',[{...base,payer:CS,payerData:'0x'},'latest'],'K5'));
show('estimateGas with payer, gas ceiling',await call('eth_estimateGas',[{...base,gas:hex(300000),payer:CS,payerData:'0x'},'latest'],'K5'));
show('estimateGas without payer',await call('eth_estimateGas',[{...base},'latest'],'K5'));
show('eth_call with payer gas=100000',await call('eth_call',[{...base,gas:hex(100000),payer:CS,payerData:'0x'},'latest'],'K5'));
show('eth_call without payer gas=100000',await call('eth_call',[{...base,gas:hex(100000)},'latest'],'K5'));
async function bisect(extra,tag){
  let lo=21000,hi=100000;
  // find smallest g such that eth_call succeeds (no error)
  const ok=async g=>{const r=await call('eth_call',[{...base,...extra,gas:hex(g)},'latest'],tag);return !r.error};
  if(!(await ok(hi))) return null;
  while(lo<hi){const mid=Math.floor((lo+hi)/2); if(await ok(mid)) hi=mid; else lo=mid+1;}
  return lo;
}
const withP=await bisect({payer:CS,payerData:'0x'},'K5-with-payer');
const withoutP=await bisect({},'K5-without-payer');
console.log('smallest succeeding gas: with payer',withP,'without payer',withoutP,'delta',withP!=null&&withoutP!=null?withP-withoutP:null);
console.log('1.10 x 34266 =',Math.ceil(1.10*34266));
