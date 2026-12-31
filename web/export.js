// The same static tree is used for standalone HTML and raster output. Only
// locally decoded images, generated diagrams and KaTeX MathML can enter it.
const exportStyle=`
.sheet{box-sizing:border-box;width:100%;background:white;color:#223044;padding:40px 48px;font:16px/1.75 "Segoe UI","Microsoft YaHei",sans-serif;overflow-wrap:anywhere}
.sheet *{box-sizing:border-box;max-width:100%}
.sheet h1,.sheet h2,.sheet h3{line-height:1.38;color:#121d31;margin:1em 0 .5em}
.sheet h1:first-child{margin-top:0;padding-bottom:16px;border-bottom:2px solid #d5dfef}
.sheet p{margin:.7em 0}
.sheet img{display:block;height:auto;max-height:940px;object-fit:contain;margin:12px auto}
.sheet pre,.sheet code{font:14px/1.6 Consolas,monospace;white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-word;background:#f1f5fa;border-radius:5px}
.sheet pre{padding:14px 18px}
.sheet .link{color:#2553a0;text-decoration:underline}
.sheet .fallback{color:#804c17;background:#fff1db;padding:2px 6px}
.sheet table{width:100%;table-layout:fixed;border-collapse:separate;border-spacing:0;margin:16px 0}
.sheet th,.sheet td{box-shadow:inset 0 0 0 .5px #b1bdd0;text-align:left;padding:8px 9px}
.sheet th{background:#eaf0f9}
.sheet blockquote{margin:12px 0;border-left:3px solid #547acb;padding-left:16px;color:#40516b}
.sheet .hljs-keyword,.sheet .hljs-selector-tag,.sheet .hljs-built_in{color:#7333a4}
.sheet .hljs-string,.sheet .hljs-title,.sheet .hljs-attr{color:#066954}
.sheet .hljs-number,.sheet .hljs-literal{color:#bf4b14}
.sheet .hljs-comment{color:#576781}
.sheet math{font:1.1em "Cambria Math",math}
.sheet math[display=block]{margin:14px 0}
`;
async function load(id,path,library){
  if(window[library])return window[library];
  let tag=document.getElementById(id);
  if(!tag){
    tag=document.createElement("script");tag.id=id;
    tag.src="./vendor/dist/js/"+path;document.head.append(tag);
  }
  await new Promise((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error("离线组件未就绪")),10000);
    tag.addEventListener("load",()=>{clearTimeout(timer);resolve();},{once:true});
    tag.addEventListener("error",()=>{clearTimeout(timer);reject(Error("离线组件加载失败"));},{once:true});
  });
  return window[library];
}

async function diagram(source){
  // Do not accept document directives, clickable targets or remote assets.
  if(source.length>30000 || !/^\s*(?:graph|flowchart|sequenceDiagram|classDiagram|stateDiagram|erDiagram|pie|gantt|mindmap)\b/.test(source) ||
      /%%\s*\{|<[^->]|\b(?:href|click|linkStyle|image|style|classDef)\b|url\s*\(|:\/\//i.test(source))throw Error();
  const id="print"+crypto.randomUUID().replaceAll("-","");
  const temp=document.createElement("div");
  temp.style.cssText="position:fixed;top:0;left:-10000px;width:724px";
  document.body.append(temp);
  try{
    const result=await window.mermaid.render(id,source,temp);
    const svg=new DOMParser().parseFromString(result.svg,"image/svg+xml").documentElement;
    if(svg.localName!=="svg" || svg.querySelector("image,script,a,iframe"))throw Error();
    const box=svg.viewBox.baseVal;
    if(!box.width || !box.height)throw Error();
    svg.removeAttribute("style");
    svg.setAttribute("width",String(box.width));svg.setAttribute("height",String(box.height));
    const img=new Image();
    img.src="data:image/svg+xml;charset=utf-8,"+encodeURIComponent(new XMLSerializer().serializeToString(svg));
    await img.decode();
    const canvas=document.createElement("canvas");
    const scale=Math.min(2,1448/box.width,1880/box.height);
    canvas.width=Math.ceil(box.width*scale);canvas.height=Math.ceil(box.height*scale);
    const ctx=canvas.getContext("2d");
    ctx.fillStyle="#fff";ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,0,canvas.width,canvas.height);
    const copy=new Image();copy.alt="流程图";copy.width=Math.round(canvas.width/2);copy.src=canvas.toDataURL();
    return copy;
  }finally{temp.remove();}
}
async function sheetFor(title,events,images){
  const sheet=document.createElement("article");sheet.className="sheet";
  const heading=document.createElement("h1");heading.textContent=title;sheet.append(heading);
  let parent=sheet,head=false,warnings=0,used=0;
  function add(tag,content=""){
    const el=document.createElement(tag);el.textContent=content;parent.append(el);return el;
  }
  const warn=label=>{add("span",label).className="fallback";warnings++;};
  const stack=[];
  for(const [kind,value] of events){
    switch(kind){
      case "end":parent=stack.pop();head=parent.closest("tr")?.className==="head";break;
      case "space":parent.append("\n");break;
      case "text":parent.append(value);break;
      case "blocked":warn("HTML 内容已停用");break;
      case "code":case "sup":case "br":case "hr":add(kind,value);break;
      case "image":{
        const data=Object.hasOwn(images,value)?images[value]:"";
        if(!/^data:image\/(png|jpeg|gif|webp);base64,/.test(data) || (used+=data.length)>64*1024*1024){warn("图片不可用或超限");break;}
        const img=new Image();img.src=data;img.alt="插图";
        try{await img.decode();parent.append(img);}catch{warn("图片已损坏");}
        break;
      }
      case "math":case "display":{
        try{
          const katex=await load("vditorKatexScript","katex/katex.min.js","katex");
          const span=add("span");
          katex.render(value,span,{output:"mathml",displayMode:kind==="display",trust:false,maxExpand:500,maxSize:30});
          span.querySelectorAll("annotation").forEach(n=>n.remove());
        }catch{warn("公式未渲染");add("code",value);}
        break;
      }
      default:{
        stack.push(parent);
        if(kind==="heading")parent=add(value);
        else if(kind==="head"){parent=add("tr");parent.className="head";head=true;}
        else if(kind==="td" && head)parent=add("th");
        else if(kind==="link"){parent=add("span");parent.className="link";}
        else if(kind==="footnote"){parent=add("div");add("sup",value);}
        else{
          parent=add(kind);
          if(kind==="ol")parent.start=Number(value);
          if(kind==="pre")parent.dataset.lang=value;
        }
      }
    }
  }
  for(const block of sheet.querySelectorAll("pre")){
    const lang=block.dataset.lang,code=block.textContent;
    delete block.dataset.lang;
    if(lang==="mermaid"){
      try{block.replaceWith(await diagram(code));}
      catch{warnings++;block.prepend("流程图无法安全渲染，保留源码\n");}
    }else if(lang && code.length<200000){
      const hl=await load("vditorHljsScript","highlight.js/highlight.min.js","hljs");
      if(hl.getLanguage(lang))block.innerHTML=hl.highlight(code,{language:lang,ignoreIllegals:true}).value;
    }
  }
  return {sheet,warnings};
}
export async function renderExport(title,events,images,ext){
  const {sheet,warnings}=await sheetFor(title,events,images);
  const blob=ext==="html"?htmlFile(sheet):await drawSheet(sheet,ext==="pdf");
  if(blob.size>96*1024*1024)throw Error("导出内容过大，请改用 Markdown");
  const encoded=await new Promise((resolve,reject)=>{
    const reader=new FileReader();
    reader.onload=()=>resolve(reader.result.split(",")[1]);
    reader.onerror=()=>reject(Error("读取导出副本失败"));
    reader.readAsDataURL(blob);
  });
  return {encoded,warnings};
}
function htmlFile(sheet){
  const head='<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:; base-uri &apos;none&apos;; form-action &apos;none&apos;">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1">';
  return new Blob([head,'<title>',sheet.firstChild.innerHTML,'</title><style>',exportStyle,
    '@media(max-width:600px){.sheet{padding:22px}}</style><body>',sheet.outerHTML,'</body></html>'],{type:'text/html;charset=utf-8'});
}

// Measure in an isolated style scope. Keep complete lines, table rows and images
// together at page boundaries, including in long paragraphs and code blocks.
function pageCuts(sheet,height){
  const origin=sheet.getBoundingClientRect().top,boxes=[];
  function protect(rect){
    // Use the same rounding on both sides of shared table borders. Rounding
    // outward makes adjacent rows overlap, pushing cuts back a whole page.
    if(rect.height&&rect.height<965)boxes.push([Math.round(rect.top-origin),Math.round(rect.bottom-origin)]);
  }
  const walker=document.createTreeWalker(sheet,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  while(walker.nextNode()){
    range.selectNodeContents(walker.currentNode);
    for(const rect of range.getClientRects())protect(rect);
  }
  for(const el of sheet.querySelectorAll('img,tr,pre,h1,h2,h3,h4,h5,h6,math'))protect(el.getBoundingClientRect());
  boxes.sort((a,b)=>a[0]-b[0]);
  const cuts=[0];
  while(height-cuts.at(-1)>1072){
    if(cuts.length>300)throw Error('超过 300 页，请改用 HTML。');
    const start=cuts.at(-1);
    let end=start+1072;
    for(;;){
      const hit=boxes.find(([a,b])=>a<end&&b>end&&a>start+10);
      if(!hit)break;
      end=hit[0];
    }
    cuts.push(end);
  }
  if(cuts.length===1||boxes.some(([,bottom])=>bottom>cuts.at(-1)))cuts.push(height);
  return cuts;
}
function encodeCanvas(canvas,type){
  return new Promise((resolve,reject)=>canvas.toBlob(blob=>blob?resolve(blob):reject(new Error('图片尺寸过大，请改用 PDF。')),type,.95));
}
async function drawSheet(sheet,pdf){
  const host=document.createElement('div');
  host.style.cssText='position:fixed;left:-9000px;top:0;width:820px;pointer-events:none';
  const root=host.attachShadow({mode:'closed'}),style=document.createElement('style');
  style.textContent=exportStyle;root.append(style,sheet);document.body.append(host);
  let cuts,xml;
  try{
    await Promise.all(Array.from(sheet.querySelectorAll('img'),img=>img.decode()));
    await document.fonts.ready;
    const height=Math.ceil(sheet.getBoundingClientRect().height);
    if(sheet.scrollWidth>821)throw Error('排版超宽，请改用 HTML 或缩短公式。');
    if(!pdf&&height>30000)throw new Error('这篇笔记过长，建议导出分页 PDF 或 HTML。');
    cuts=pdf?pageCuts(sheet,height):[0,height];
    const serializer=new XMLSerializer();
    xml=serializer.serializeToString(style)+serializer.serializeToString(sheet);
  }finally{host.remove()}
  const pages=[];
  for(let i=1;i<cuts.length;i++){
    const y=cuts[i-1],h=cuts[i]-y;
    const scale=pdf?2:Math.min(2,Math.floor(31000/h));
    const svg='<svg xmlns="http://www.w3.org/2000/svg" width="'+820*scale+'" height="'+h*scale+
      '" viewBox="0 '+y+' 820 '+h+'"><foreignObject width="820" height="'+cuts.at(-1)+'">'+xml+'</foreignObject></svg>';
    const img=new Image();img.src='data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg);
    await img.decode();
    const canvas=document.createElement('canvas');
    canvas.width=820*scale;canvas.height=(pdf?1160:h)*scale;
    const ctx=canvas.getContext('2d');ctx.fillStyle='white';ctx.fillRect(0,0,canvas.width,canvas.height);
    ctx.drawImage(img,0,pdf?44*scale:0);
    const data=await encodeCanvas(canvas,pdf?'image/jpeg':'image/png');
    canvas.width=canvas.height=0;
    if(!pdf)return data;
    pages.push(data);
  }
  return pdfFile(pages);
}

// One high resolution JPEG per A4 page. All syntax outside the streams is ASCII.
function pdfFile(images){
  const chunks=[],offsets=[0];
  let position=0;
  function write(...parts){
    for(const part of parts){chunks.push(part);position+=typeof part==='string'?part.length:part.size}
  }
  function obj(...parts){
    const id=offsets.length;offsets.push(position);
    write(id+' 0 obj\n',...parts,'\nendobj\n');
  }
  write('%PDF-1.4\n');
  obj('<< /Type /Catalog /Pages 2 0 R >>');
  obj('<< /Type /Pages /Count '+images.length+' /Kids ['+images.map((_,i)=>(3+3*i)+' 0 R').join(' ')+'] >>');
  images.forEach((image,i)=>{
    const id=3+3*i;
    obj('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /XObject << /PageImg '+(id+1)+' 0 R >> >> /Contents '+(id+2)+' 0 R >>');
    obj('<< /Type /XObject /Subtype /Image /Width 1640 /Height 2320 /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length '+image.size+' >>\nstream\n',image,'\nendstream');
    const paint='q 595 0 0 842 0 0 cm /PageImg Do Q\n';
    obj('<< /Length '+paint.length+' >>\nstream\n'+paint+'endstream');
  });
  const start=position;
  write('xref\n0 '+offsets.length+'\n0000000000 65535 f \n');
  for(const offset of offsets.slice(1))write(String(offset).padStart(10,'0')+' 00000 n \n');
  write('trailer\n<< /Size '+offsets.length+' /Root 1 0 R >>\nstartxref\n'+start+'\n%%EOF\n');
  return new Blob(chunks,{type:'application/pdf'});
}
