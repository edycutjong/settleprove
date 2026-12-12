import { call, hex, pad32 } from './rpc.mjs';
import { execSync } from 'node:child_process';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B', APP='0x8C8bd92385A2945B1C9Dc3e6E33b4b24E09c0983', B='0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910';
const sig='checkPayment((uint256,address,uint64,uint64,uint256,uint256,(address,uint256,bytes)[],bytes))';
const cd=(gas,fee,to=APP,val=0,sel='a444f5e9')=>execSync(`cast calldata "${sig}" "(688689,${B},1,${gas},${fee},0,[(${to},${val},0x${sel}${'0'.repeat(63)}1)],0x)"`).toString().trim();
const names=['Approved','Paused','WrongChain','SenderMismatch','NotSingleCall','WrongTarget','NonZeroValue','WrongSelector','GasLimitTooHigh','InsufficientBudget'];
const dec=r=>{if(r.error)return {error:r.error};const w=r.result.slice(2).match(/.{64}/g);return {decision:names[parseInt(w[0],16)],reserveWei:BigInt('0x'+w[1]).toString(),remainingWei:BigInt('0x'+w[2]).toString()}};
const cases={
 'kit-default (gas 53477, fee 10 gwei)':cd(53477,10000000000),
 'tight (gas 37693, fee 1 gwei)':cd(37693,1000000000),
 'value=1':cd(37693,1000000000,APP,1),
 'wrong selector ping()':cd(37693,1000000000,APP,0,'5c36b186'),
 'gas above cap 300001':cd(300001,1000000000),
 'wrong target':cd(37693,1000000000,B),
};
const out={};
for(const [k,v] of Object.entries(cases)) out[k]=dec(await call('eth_call',[{to:CS,data:v},'latest'],'K4abi'));
console.log(JSON.stringify(out,null,1));
