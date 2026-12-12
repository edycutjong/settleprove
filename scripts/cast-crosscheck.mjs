import fs from 'node:fs'; import {execFileSync} from 'node:child_process';
const dir=process.argv[2]; const out=[];
const q=x=>{const n=BigInt(x);if(n===0n)return '0x';let h=n.toString(16);if(h.length%2)h='0'+h;return '0x'+h;};
for(const f of fs.readdirSync(dir).filter(x=>/^tx-.*rpc\.json$/.test(x))){
  const j=JSON.parse(fs.readFileSync(dir+'/'+f)).response.result;
  const fields=[q(j.chainId),q(j.nonce),q(j.maxPriorityFeePerGas),q(j.maxFeePerGas),q(j.gas),j.to||'0x',q(j.value),j.input,[],j.payer,j.payerData,q(j.v),q(j.r),q(j.s)];
  try{
    const enc=execFileSync('cast',['to-rlp',JSON.stringify(fields)]).toString().trim();
    const h=execFileSync('cast',['keccak','0x53'+enc.slice(2)]).toString().trim();
    out.push({file:f,castHash:h,chainHash:j.hash,match:h===j.hash});
  }catch(e){out.push({file:f,error:String(e.stderr||e).slice(0,160),fields});}
}
console.log(JSON.stringify(out,null,1));
