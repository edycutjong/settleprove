import { call, hex } from './rpc.mjs';
import { writeFileSync } from 'node:fs';
const T0='0x4efe7c07b1c032b2c32c584cfba83ea44201aebdfc312825258a9961cceba599';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const FROM=34256218, TO=34360217;
const events=[];
for(let s=FROM;s<=TO;s+=1000){
  const e=Math.min(s+999,TO);
  const r=await call('eth_getLogs',[{address:CS,topics:[T0],fromBlock:hex(s),toBlock:hex(e)}],'k4-logs');
  if(r.error){console.log('ERR',s,JSON.stringify(r.error));continue}
  for(const l of r.result) events.push({block:parseInt(l.blockNumber,16),tx:l.transactionHash,sender:'0x'+l.topics[1].slice(26),nonce:parseInt(l.topics[2],16),reserved:BigInt('0x'+l.data.slice(2,66)).toString(),remaining:BigInt('0x'+l.data.slice(66,130)).toString()});
  await sleep(250);
}
console.log('events',events.length,'blocks',new Set(events.map(e=>e.block)).size,'senders',new Set(events.map(e=>e.sender)).size);
const txs=[];
for(const ev of events){
  const t=(await call('eth_getTransactionByHash',[ev.tx],'k4-tx')).result;
  txs.push({...ev,type:t.type,gas:BigInt(t.gas).toString(),maxFee:BigInt(t.maxFeePerGas??t.gasPrice).toString(),prio:t.maxPriorityFeePerGas!=null?BigInt(t.maxPriorityFeePerGas).toString():null,to:t.to,payer:t.payer??null,nonceTx:parseInt(t.nonce,16)});
  await sleep(250);
}
writeFileSync('k4-data.json',JSON.stringify(txs));
const s53=txs.filter(t=>t.type==='0x53');
const mf=s53.map(t=>BigInt(t.maxFee)).sort((a,b)=>a<b?-1:a>b?1:0);
const dist={};for(const m of mf){const k=(Number(m)/1e9).toString();dist[k]=(dist[k]||0)+1}
console.log('sum reserved',txs.reduce((a,t)=>a+BigInt(t.reserved),0n).toString());
console.log('n0x53',s53.length,'direct',txs.filter(t=>t.type!=='0x53').length,'minMaxFee',mf[0].toString(),'<=2.2gwei',mf.filter(m=>m<=2200000000n).length);
console.log('dist gwei->count',JSON.stringify(dist));
