import { call, pad32 } from './rpc.mjs';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B', TS='0x78e4F60a08118F57b63f063bAC296cC38a4adA66', REG='0x6971878d08a820dcd2ac83a879752788ade4f6c5';
const A='0xcdE6760ad0b4fF52Bcf626A35299C6808d935E57',B='0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910',C='0xEa4B2A720FF2DDD0D1de042C0f8BA9c353f49471';
const out={};
const head = await call('eth_blockNumber',[],'K0'); out.head=head.result; const H=head.result;
for (const [n,a] of Object.entries({A,B,C})) {
  out[n]={};
  out[n].granted_CS=(await call('eth_call',[{to:CS,data:'0x85aa6e09'+pad32(a)},H],'K0')).result;
  out[n].remaining_CS=(await call('eth_call',[{to:CS,data:'0x41c354d9'+pad32(a)},H],'K0')).result;
  out[n].granted_TS=(await call('eth_call',[{to:TS,data:'0x85aa6e09'+pad32(a)},H],'K0'));
  out[n].balance=(await call('eth_getBalance',[a,H],'K0')).result;
  out[n].nonce=(await call('eth_getTransactionCount',[a,H],'K0')).result;
  out[n].nonce_pending=(await call('eth_getTransactionCount',[a,'pending'],'K0')).result;
}
out.maxGasPriceOf_CS=(await call('eth_call',[{to:REG,data:'0xf96f3820'+pad32(CS)},H],'K0')).result;
out.lockedBalanceOf_CS=(await call('eth_call',[{to:REG,data:'0x59355736'+pad32(CS)},H],'K0')).result;
out.baseFeeBlock=(await call('eth_getBlockByNumber',[H,false],'K0')).result?.baseFeePerGas;
out.gasPrice=(await call('eth_gasPrice',[],'K0')).result;
console.log(JSON.stringify(out,null,1));
