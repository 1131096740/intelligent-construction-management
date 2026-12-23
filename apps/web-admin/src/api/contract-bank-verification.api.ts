import {apiFetch} from "./api-fetch";
import {extractApiErrorMessage, extractResponseRequestId} from "./error-message";
export interface BankVerificationData{canPrepare:boolean;canReview:boolean;canReadEvidence:boolean;page:number;pageSize:number;total:number;companies:Array<{value:string;label:string}>;rows:Array<{id:string;companyEntityId?:string;companyName:string;accountLast4:string;bankReference:string;direction:string;amountCents:string;occurredAt:string;status:string;reason:string;evidenceFileId:string;canConfirm:boolean;canWithdraw?:boolean;canEditDraft?:boolean;canResubmit?:boolean;canAbandon?:boolean}>}
async function read<T>(path: string): Promise<T> {
  const response = await apiFetch(path);
  if (response.ok) return response.json() as Promise<T>;
  const value = await response.json().catch(() => null);
  throw new Error(extractApiErrorMessage(value, response.status, "台账读取失败，请刷新后重试", extractResponseRequestId(response.headers, value)));
}
async function request<T>(path:string,body?:unknown,method:"POST"|"PATCH"="POST"):Promise<T>{const response=await apiFetch(path,body!==undefined?{method,headers:{"content-type":"application/json"},body:JSON.stringify(body)}:{});const value=await response.json().catch(()=>null);if(!response.ok)throw new Error(extractApiErrorMessage(value,response.status,"银行核验失败",extractResponseRequestId(response.headers,value)));return value as T;}
export function fetchBankVerifications(projectId:string,page=1,status="pending_confirm") { return read<BankVerificationData>(`/contract-bank-verifications?${new URLSearchParams({projectId,page:String(page),status})}`); }
export const prepareBankVerification=(body:{projectId:string;companyEntityId:string;accountNumber:string;bankReference:string;direction:string;amountCents:string;occurredAt:string;evidenceFileId:string;reason:string;idempotencyKey:string;confirmationPassword:string})=>request("/contract-bank-verifications",body);
export const decideBankVerification=(id:string,body:{decision:"confirm"|"return";holderEvidenceFileId?:string;accountNumber?:string;confirmationPassword:string})=>request(`/contract-bank-verifications/${encodeURIComponent(id)}/decision`,body);
export const withdrawBankVerification=(id:string,body?:{reason?:string})=>request(`/contract-bank-verifications/${encodeURIComponent(id)}/withdraw`,body??{});
export const updateBankVerificationDraft=(id:string,body:{companyEntityId?:string;accountNumber?:string;bankReference?:string;direction?:string;amountCents?:string;occurredAt?:string;evidenceFileId?:string;reason?:string})=>request(`/contract-bank-verifications/${encodeURIComponent(id)}/draft`,body,"PATCH");
export const resubmitBankVerificationDraft=(id:string,body?:{companyEntityId?:string;accountNumber?:string;bankReference?:string;direction?:string;amountCents?:string;occurredAt?:string;evidenceFileId?:string;reason?:string})=>request(`/contract-bank-verifications/${encodeURIComponent(id)}/resubmit`,body??{});
export const abandonBankVerificationDraft=(id:string,body?:{reason?:string})=>request(`/contract-bank-verifications/${encodeURIComponent(id)}/abandon`,body??{});
