import { call, hex, pad32 } from './rpc.mjs';
const CS='0xfa219f1493d5ee63cebc266327e40f0a299d431b', REG='0x6971878d08a820dcd2ac83a879752788ade4f6c5';
export async function spot(N, tag='spot') {
  const o={block:N};
  const blk=(await call('eth_getBlockByNumber',[hex(N),true],tag)).result;
  o.baseFee=blk.baseFeePerGas; o.nTx=blk.transactions.length;
  o.txs=[];
  let owed=0n;
  for(const t of blk.transactions){
    const rc=(await call('eth_getTransactionReceipt',[t.hash],tag)).result;
    const row={hash:t.hash,type:t.type,from:t.from,to:t.to,payer:t.payer??null,status:rc.status,gasUsed:BigInt(rc.gasUsed).toString(),gasLimit:BigInt(t.gas).toString(),maxFee:BigInt(t.maxFeePerGas??t.gasPrice).toString(),effGasPrice:rc.effectiveGasPrice?BigInt(rc.effectiveGasPrice).toString():null,selector:t.input.slice(0,10),nLogs:rc.logs.length,quotaReserved:rc.logs.filter(l=>l.topics[0].startsWith('0x4efe7c07')).map(l=>({sender:'0x'+l.topics[1].slice(26),reserved:BigInt('0x'+l.data.slice(2,66)).toString(),remaining:BigInt('0x'+l.data.slice(66,130)).toString()})),touchesReg:rc.logs.some(l=>l.address.toLowerCase()===REG)};
    if(t.type==='0x53'&&t.payer?.toLowerCase()===CS){row.feeObligation=(BigInt(rc.gasUsed)*BigInt(rc.effectiveGasPrice)).toString();owed+=BigInt(rc.gasUsed)*BigInt(rc.effectiveGasPrice);}
    o.txs.push(row);
  }
  o.owedWei=owed.toString();
  const L=async b=>BigInt((await call('eth_call',[{to:REG,data:'0x59355736'+pad32(CS)},hex(b)],tag)).result);
  const Lp=await L(N-1), Ln=await L(N);
  o.lockedBefore=Lp.toString(); o.lockedAfter=Ln.toString(); o.chargedWei=(Lp-Ln).toString();
  o.regLogs=(await call('eth_getLogs',[{address:REG,fromBlock:hex(N),toBlock:hex(N)}],tag)).result?.length;
  o.sendersBudget=[];
  for(const t of o.txs) for(const q of t.quotaReserved){
    const R=async b=>BigInt((await call('eth_call',[{to:'0xfa219F1493D5ee63cEbC266327E40F0A299D431B',data:'0x41c354d9'+pad32(q.sender)},hex(b)],tag)).result);
    const a=await R(N-1), b=await R(N);
    o.sendersBudget.push({sender:q.sender,before:a.toString(),after:b.toString(),delta:(a-b).toString(),reservedInLog:q.reserved});
  }
  o.reconciles = o.chargedWei===o.owedWei;
  return o;
}
if(process.argv[1].endsWith('spot.mjs')){ for(const n of process.argv.slice(2)) console.log(JSON.stringify(await spot(Number(n)),null,1)); }
