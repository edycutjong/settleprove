import { call } from './rpc.mjs';
import { readFileSync, writeFileSync } from 'node:fs';
const ev=new Set(JSON.parse(readFileSync('k4-data.json')).map(e=>e.tx));
let rows=[];for(let p=1;p<=5;p++)rows=rows.concat(JSON.parse(readFileSync(`ss-${p}.json`)).data);
const c=rows.filter(r=>r.transaction_type===83&&!ev.has(r.hash));
const step=Math.max(1,Math.floor(c.length/40)); const pick=c.filter((_,i)=>i%step===0).slice(0,40);
const out=[];
for(const r of pick){const t=(await call('eth_getTransactionByHash',[r.hash],'prio')).result;out.push({hash:r.hash,block:r.block_number,prio:BigInt(t.maxPriorityFeePerGas).toString(),maxFee:BigInt(t.maxFeePerGas).toString(),payer:t.payer,to:t.to});await new Promise(r=>setTimeout(r,200));}
writeFileSync('prio-sample.json',JSON.stringify(out));
const d={};for(const o of out)d[o.prio]=(d[o.prio]||0)+1;console.log('sampled',out.length,'prio dist',d,'payers',[...new Set(out.map(o=>o.payer))]);
console.log(out.filter(o=>o.prio!=='0').slice(0,3));
