import { call, hex } from './rpc.mjs';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B';
const T0='0x4efe7c07b1c032b2c32c584cfba83ea44201aebdfc312825258a9961cceba599';
const [from,to]=process.argv.slice(2).map(Number);
const r=await call('eth_getLogs',[{address:CS,topics:[T0],fromBlock:hex(from),toBlock:hex(to)}],'logs');
if(r.error){console.log(JSON.stringify(r.error));process.exit()}
for(const l of r.result){console.log(parseInt(l.blockNumber,16),l.transactionHash,'sender',l.topics[1].slice(26),'nonce',parseInt(l.topics[2],16),'reserved',BigInt('0x'+l.data.slice(2,66)).toString(),'remaining',BigInt('0x'+l.data.slice(66,130)).toString())}
console.log('count',r.result.length);
