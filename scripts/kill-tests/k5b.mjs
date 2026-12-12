import { call, hex } from './rpc.mjs';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B', APP='0x8C8bd92385A2945B1C9Dc3e6E33b4b24E09c0983', B='0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910';
const data='0xa444f5e9'+'0'.repeat(63)+'1';
for (const g of [34265,34266,37693]) {
  const r=await call('eth_call',[{from:B,to:APP,data,value:'0x0',maxFeePerGas:hex(1000000000),maxPriorityFeePerGas:'0x0',gas:hex(g),payer:CS,payerData:'0x'},'latest'],'K5b');
  console.log(g,'with payer',r.error?'ERR '+r.error.message:'OK');
}
