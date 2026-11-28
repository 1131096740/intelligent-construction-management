'use strict';
async function withRefundGuard({read,verify,consume,receipt}) {
 const before=await read();
 verify(before,before);
 let result,primary;
 try { result=await consume(); } catch(error) { primary=error; }
 try { verify(before,await read()); receipt.refund353GuardsPreserved=true; }
 catch(error) {
  receipt.refund353GuardFailure=true;
  if(!primary) primary=error;
 }
 if(primary) throw primary;
 return result;
}
module.exports={withRefundGuard};
