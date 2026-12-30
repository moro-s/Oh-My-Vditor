const formatList=[
  ['图片','png','picture'],['Markdown','md','markdown'],['PDF','pdf','file'],['HTML','html','markup']
];
function closeFormats(){
  $('formats').hidden=true;
  $('popup').querySelector('[aria-haspopup]')?.setAttribute('aria-expanded','false');
}
function exportButton(box,target){
  const open=()=>showFormats(b,target);
  const b=button(box,'导出',icon('export')+'<span>导出</span>'+icon('right'),open);
  b.setAttribute('aria-haspopup','true');b.setAttribute('aria-expanded','false');
  b.setAttribute('aria-controls','formats');
  b.onpointerenter=e=>{if(e.pointerType==='mouse')open()};
  b.onkeydown=e=>{
    if(e.key==='ArrowRight'){e.preventDefault();open();$('formats').firstChild.focus()}
  };
}
function showFormats(anchor,target){
  const box=$('formats');
  if(!box.hidden)return;
  box.replaceChildren();
  for(const [label,ext,symbol] of formatList){
    const b=button(box,label,icon(symbol),()=>{closeMenu();exportNote(ext,target)});
    text(b,label);text(b,'.'+ext,'extension');
    b.onkeydown=e=>{
      if(e.key==='ArrowLeft'){e.preventDefault();closeFormats();anchor.focus()}
    };
  }
  box.hidden=false;anchor.setAttribute('aria-expanded','true');
  const parent=$('popup').getBoundingClientRect(),row=anchor.getBoundingClientRect();
  const right=parent.right+box.offsetWidth<innerWidth-6;
  anchor.querySelector('.right').style.transform=right?'':'rotate(180deg)';
  const x=right?parent.right-2:parent.left-box.offsetWidth+2;
  box.style.left=Math.max(6,Math.min(innerWidth-box.offsetWidth-6,x))+'px';
  box.style.top=Math.max(6,Math.min(row.top-6,innerHeight-box.offsetHeight-6))+'px';
}
function saveDownload(name,blob){
  const a=document.createElement('a');
  a.download=name;a.href=URL.createObjectURL(blob);
  a.click();setTimeout(()=>URL.revokeObjectURL(a.href),30000);
}

// A detached, allowlisted document keeps editor controls and executable markup out.
const exportStyle=[
  '.sheet{box-sizing:border-box;max-width:820px;margin:0 auto;padding:44px 54px;background:white;color:#263245;font:16px/1.8 "Segoe UI","Microsoft YaHei",sans-serif;overflow-wrap:anywhere;color-scheme:light}',
  '.sheet h1,.sheet h2,.sheet h3,.sheet h4{color:#172236;line-height:1.45;margin:1.2em 0 .45em}',
  '.sheet h1.title{font-size:30px;border-bottom:2px solid #dce5fa;padding-bottom:18px;margin:0 0 24px}',
  '.sheet h2{font-size:22px}.sheet h3{font-size:18px}.sheet p{margin:10px 0}',
  '.sheet pre,.sheet code{background:#f1f4fa;color:#30466f;border-radius:5px;font:14px/1.7 Consolas,monospace}',
  '.sheet code{padding:2px 4px}.sheet pre{padding:16px 20px;white-space:pre-wrap}.sheet pre code{padding:0}',
  '.sheet blockquote{margin:16px 0;padding-left:15px;border-left:3px solid #829dec;color:#536583}',
  '.sheet img{max-width:100%;height:auto;display:block;margin:12px auto;border-radius:7px}',
  '.sheet table{border-collapse:collapse;max-width:100%}.sheet td,.sheet th{border:1px solid #d4ddea;padding:7px 13px}',
  '.sheet th{background:#f1f4fa}.sheet a{color:#335cbe}.sheet hr{border:0;border-top:1px solid #d4ddea}'
].join('\n');
const safeTags=new Set('p div span h1 h2 h3 h4 h5 h6 strong b em i del s u mark sup sub br hr blockquote ul ol li pre code table thead tbody tfoot tr th td a img'.split(' '));
function safeCopy(node){
  if(node.nodeType===Node.TEXT_NODE)return document.createTextNode(node.data);
  const tag=node.localName;
  if(!tag||!safeTags.has(tag)){
    if(tag==='input'&&node.type==='checkbox')return document.createTextNode(node.checked?'☑ ':'☐ ');
    return document.createTextNode(node.textContent||'');
  }
  const el=document.createElement(tag);
  if(tag==='img'){
    const src=node.getAttribute('src')||'';
    if(/^(\.\/)?kyoto\.png$/.test(src))el.src=window.kyotoExport;
    else if(/^data:image\/(png|jpeg|webp|gif);base64,[a-z0-9+/=]+$/i.test(src))el.src=src;
    else return document.createTextNode('〔图片 · '+(node.alt||'未嵌入')+'〕');
    el.alt=node.alt;
  }
  if(tag==='a'){
    const href=node.getAttribute('href')||'';
    if(/^https?:\/\//i.test(href)){el.href=href;el.rel='noreferrer noopener'}
  }
  if(tag==='ol')el.start=node.start;
  for(const child of node.childNodes)el.append(safeCopy(child));
  return el;
}
async function buildSheet(title,markdown){
  const input=document.createElement('template');
  input.innerHTML=ed.vditor.lute.Md2HTML(markdown);
  if(!window.kyotoExport&&input.content.querySelector('img[src="kyoto.png"],img[src="./kyoto.png"]')){
    // A file: image cannot be read back from a canvas. Use the packaged copy.
    await new Promise((resolve,reject)=>{
      const script=document.createElement('script');script.src='kyoto-export.js';
      script.onload=resolve;script.onerror=()=>reject(new Error('无法载入本地示例图。'));
      document.head.append(script);
    });
  }
  const sheet=document.createElement('div');sheet.className='sheet';
  const h=document.createElement('h1');h.className='title';h.textContent=title;sheet.append(h);
  for(const node of input.content.childNodes)sheet.append(safeCopy(node));
  return sheet;
}
function htmlFile(sheet){
  const head='<!doctype html><html lang="zh-CN"><meta charset="utf-8">'+
    '<meta http-equiv="Content-Security-Policy" content="default-src &apos;none&apos;; style-src &apos;unsafe-inline&apos;; img-src data:">'+
    '<meta name="viewport" content="width=device-width,initial-scale=1">';
  return new Blob([head,'<title>',sheet.firstChild.innerHTML,'</title><style>',exportStyle,
    '@media(max-width:600px){.sheet{padding:22px}}</style><body>',sheet.outerHTML,'</body></html>'],{type:'text/html;charset=utf-8'});
}

// Measure in an isolated style scope. Keep complete lines, table rows and images
// together at page boundaries, including in long paragraphs and code blocks.
function pageCuts(sheet,height){
  const origin=sheet.getBoundingClientRect().top,boxes=[];
  function protect(rect){
    if(rect.height&&rect.height<965)boxes.push([Math.floor(rect.top-origin),Math.ceil(rect.bottom-origin)]);
  }
  const walker=document.createTreeWalker(sheet,NodeFilter.SHOW_TEXT);
  const range=document.createRange();
  while(walker.nextNode()){
    range.selectNodeContents(walker.currentNode);
    for(const rect of range.getClientRects())protect(rect);
  }
  for(const el of sheet.querySelectorAll('img,tr,pre,h1,h2,h3,h4,h5,h6'))protect(el.getBoundingClientRect());
  const cuts=[0];
  while(height-cuts.at(-1)>1072){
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
async function exportNote(ext,target){
  flush();
  const title=escapeTitle(target.title),body=target.body;
  const name=title.replace(/[\\/:*?"<>|\u0000-\u001f]/g,'_')+'.'+ext;
  try{
    if(ext==='md')return saveDownload(name,new Blob([body],{type:'text/markdown;charset=utf-8'}));
    const sheet=await buildSheet(title,body);
    const blob=ext==='html'?htmlFile(sheet):await drawSheet(sheet,ext==='pdf');
    saveDownload(name,blob);
  }catch(error){
    dialog('导出失败','');
    text($('content'),error.message||'无法生成文件，请尝试导出 Markdown。');
  }
}
