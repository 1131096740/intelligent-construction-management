'use strict';
// Called only with the local synthetic HTTP response. Return fixed categories and booleans.
function observeGeneration(body, generationId, expected) {
 const b=body && typeof body==='object' ? body : {};
 const docs=Array.isArray(b.documents) ? b.documents : [];
 const matches=docs.filter(d=>d && typeof d==='object' && d.id===generationId);
 const d=matches[0], v=b.version && typeof b.version==='object' ? b.version : {};
 const status=d && ['queued','processing','success','failed'].includes(d.status) ? d.status : 'OTHER';
 return { matchCount: matches.length===0 ? 'ZERO' : matches.length===1 ? 'ONE' : 'MULTIPLE', status,
  draftPurpose: d?.purpose==='draft', sourceRevisionMatches: d?.sourceRevision===expected.sourceRevision,
  contentRevisionMatches: d?.documentContentRevision===expected.documentContentRevision,
  fingerprintMatches: d?.documentContentFingerprint===expected.documentContentFingerprint,
  hasDocx: typeof d?.docxFileId==='string', hasPdf: typeof d?.pdfFileId==='string',
  filesDistinct: typeof d?.docxFileId==='string' && typeof d?.pdfFileId==='string' && d.docxFileId!==d.pdfFileId,
  latestMatches: v.latestDraftPreviewDocumentId===generationId };
}
module.exports={observeGeneration};
