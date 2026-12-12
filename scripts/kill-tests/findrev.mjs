import { call, hex } from './rpc.mjs';
const T0='0x4efe7c07b1c032b2c32c584cfba83ea44201aebdfc312825258a9961cceba599';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
let s=34256218, found=[];
for(let w=0;w<4&&found.length<2;w++){
  const r=await call('eth_getLogs',[{address:CS,topics:[T0],fromBlock:hex(s),toBlock:hex(s+999)}],'findrev');
  for(const l of r.result){const rc=(await call('eth_getTransactionReceipt',[l.transactionHash],'findrev')).result; if(rc.status==='0x0'&&rc.type==='0x53'){found.push([parseInt(l.blockNumber,16),l.transactionHash]);if(found.length>=2)break;}}
  s+=1000;
}
console.log(found);
