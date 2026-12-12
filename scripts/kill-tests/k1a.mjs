import { call, hex } from './rpc.mjs';
const b = await call('eth_getBlockByNumber',[hex(34256492),true],'K1a');
console.log(JSON.stringify(b.result.transactions.map(t=>({hash:t.hash,type:t.type,from:t.from,to:t.to,payer:t.payer,keys:Object.keys(t)})),null,1));
console.log(Object.keys(b.result));
const h=b.result.transactions[0].hash;
const t=await call('eth_getTransactionByHash',[h],'K1a');
console.log(JSON.stringify(t.result,null,1));
const r=await call('eth_getTransactionReceipt',[h],'K1a');
console.log(JSON.stringify(r.result,null,1));
