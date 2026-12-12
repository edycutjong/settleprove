import { call, hex, pad32 } from './rpc.mjs';
const CS='0xfa219F1493D5ee63cEbC266327E40F0A299D431B', REG='0x6971878d08a820dcd2ac83a879752788ade4f6c5';
const S1='0x20225d6ff72bd6d2759a88eac365cec1eac9c4e4'; // sender of first window event (block 34256292)
const B='0x3C7f88Bd88b7b0e52AdcCa7AA15c62bBD23c9910', A='0xcdE6760ad0b4fF52Bcf626A35299C6808d935E57';
const out={};
const rd=async(label,to,data,blk)=>{const r=await call('eth_call',[{to,data},hex(blk)],'K2');out[label]=r.error?{error:r.error}:r.result;};
for(const b of [34256218,34256291,34256292]){
  await rd('lockedBalanceOf@'+b,REG,'0x59355736'+pad32(CS),b);
  await rd('remainingBudgetWei(S1)@'+b,CS,'0x41c354d9'+pad32(S1),b);
}
// oldest block readable at all? probe far back
for(const b of [34000000,33000000]) await rd('lockedBalanceOf@'+b,REG,'0x59355736'+pad32(CS),b);
const head=parseInt((await call('eth_blockNumber',[],'K2')).result,16); out.head=head;
await rd('allowedTarget()',CS,'0x'+(await import('node:child_process')).execSync('cast sig "allowedTarget()"').toString().trim().slice(2),head);
await rd('allowedSelector()',CS,'0x'+(await import('node:child_process')).execSync('cast sig "allowedSelector()"').toString().trim().slice(2),head);
await rd('maxGasLimitPerTx()',CS,'0x'+(await import('node:child_process')).execSync('cast sig "maxGasLimitPerTx()"').toString().trim().slice(2),head);
await rd('registry()',CS,'0x7b103999',head);
await rd('maxGasPriceOf(CS)',REG,'0xf96f3820'+pad32(CS),head);
await rd('lockedBalanceOf(CS)@head',REG,'0x59355736'+pad32(CS),head);
await rd('paused()',CS,'0x'+(await import('node:child_process')).execSync('cast sig "paused()"').toString().trim().slice(2),head);
console.log(JSON.stringify(out,null,1));
