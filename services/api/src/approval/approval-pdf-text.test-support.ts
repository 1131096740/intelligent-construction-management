import { spawnSync } from "node:child_process";
import { resolve } from "node:path";

export function pdfPublicTextItems(buffer: Buffer) {
  const pdfjs = require.resolve("pdfjs-dist/legacy/build/pdf.mjs", {paths: [resolve(__dirname, "../../../../apps/web-admin")]});
  const parsed = spawnSync(process.execPath, ["--input-type=module", "-e", `
    import {pathToFileURL} from "node:url";
    const {getDocument} = await import(pathToFileURL(process.argv[1]).href);
    const chunks=[]; for await (const chunk of process.stdin) chunks.push(chunk);
    const task=getDocument({data:new Uint8Array(Buffer.concat(chunks)),verbosity:0}); const doc=await task.promise;
    const items=[];
    for(let page=1;page<=doc.numPages;page++) {
      const content=await (await doc.getPage(page)).getTextContent();
      for(const item of content.items) {
        if(!("str" in item) || !item.str) continue;
        const x=item.transform[4], y=item.transform[5], width=typeof item.width==="number"?item.width:0;
        const fontSize=Math.max(Math.hypot(item.transform[0], item.transform[1]), typeof item.height==="number"?item.height:0, 8);
        const isSpace=!item.str.trim();
        if(isSpace && (width<=0.1 || width>fontSize*0.65)) continue;
        const prev=items[items.length-1];
        const minX=prev ? (prev.spaceStartX!==undefined ? prev.spaceStartX : prev.endX-1) : 0;
        if(prev && prev.page===page && Math.abs(prev.y-y)<1 && x>=minX && x-prev.endX<2.5) {
          prev.text+=item.str;
          prev.endX=prev.spaceStartX!==undefined && !isSpace ? x+width : Math.max(prev.endX, x+width);
          prev.spaceStartX=isSpace ? x : undefined;
        } else {
          items.push({page,text:item.str,x,y,endX:x+width,spaceStartX:isSpace ? x : undefined});
        }
      }
    }
    process.stdout.write(JSON.stringify(items.map(({page,text,x,y})=>({page,text:text.trim(),x,y})))); await task.destroy();
  `, pdfjs], {input: buffer, maxBuffer: 4 * 1024 * 1024});
  if (parsed.status !== 0) throw new Error(`PDF公开输出坐标解析失败：${parsed.stderr.toString()}`);
  const items = JSON.parse(parsed.stdout.toString()) as Array<{page:number;text:string;x:number;y:number}>;
  return items;
}
