import { call, hex } from './rpc.mjs';
export async function shape(h, tag='K8'){
  const t=(await call('eth_getTransactionByHash',[h],tag)).result;
  const rc=(await call('eth_getTransactionReceipt',[h],tag)).result;
  const N=parseInt(t.blockNumber,16);
  const blk=(await call('eth_getBlockByNumber',[hex(N),false],tag)).result;
  const bal=async b=>BigInt((await call('eth_getBalance',[t.from,hex(b)],tag)).result);
  const b0=await bal(N-1), b1=await bal(N);
  const gu=BigInt(rc.gasUsed), gl=BigInt(t.gas), eff=BigInt(rc.effectiveGasPrice), val=BigInt(t.value);
  const delta=b0-b1;
  return {hash:h,block:N,type:t.type,status:rc.status,from:t.from,to:t.to,nTxInBlock:blk.transactions.length,gasUsed:gu.toString(),gasLimit:gl.toString(),effectiveGasPrice:eff.toString(),maxFee:BigInt(t.maxFeePerGas??t.gasPrice).toString(),value:val.toString(),
    quotaReservedLogs:rc.logs.filter(l=>l.topics[0].startsWith('0x4efe7c07')).length,
    balanceBefore:b0.toString(),balanceAfter:b1.toString(),balanceDelta:delta.toString(),
    gasUsedTimesPrice:(gu*eff).toString(),gasLimitTimesPrice:(gl*eff).toString(),
    matches: delta===gu*eff?'gasUsed x effectiveGasPrice (value not debited)':(delta===gl*eff?'gasLimit x effectiveGasPrice':'NEITHER')};
}
if(process.argv[1].endsWith('k8.mjs')) for(const h of process.argv.slice(2)) console.log(JSON.stringify(await shape(h),null,1));
