// Comparison is display-only. Never reconstruct a merge draft from normalized lines.
export type Side = {bytes:number;sha256:string;kind:"note"|"attachment"} | null;
export type Difference = {path:string;action:string;expected:{local:Side;remote:Side}};
export type Versions = [string|null,string|null];
export type Pair = {left:number;right:number;changed:boolean};

// Only emphasize the middle of a changed pair. Compare Unicode code points,
// so the two halves of a non-BMP character can never land in separate spans.
export function highlight(left:string,right:string){
  const a=Array.from(left),b=Array.from(right);
  let start=0,end=0;
  const limit=Math.min(a.length,b.length);
  while(start<limit&&a[start]===b[start])start++;
  while(start+end<limit&&a.at(-end-1)===b.at(-end-1))end++;
  return [a,b].map(s=>[s.slice(0,start).join(""),s.slice(start,s.length-end).join(""),s.slice(s.length-end).join("")]);
}

export function options({action,expected:{local,remote}}:Difference):Record<string,string>{
  if(!local||!remote){
    const items:Record<string,string>={preserve:local?"恢复远端文件":"恢复本机文件"};
    if(action==="delete_local")items.delete="确认删除本机文件";
    if(action==="delete_remote")items.delete="确认删除远端文件";
    return items;
  }
  const items:Record<string,string>={
    local:"保留本机",remote:"保留远端",both_local:"保留双方，远端另存",both_remote:"保留双方，本机另存"
  };
  if(local.kind==="note")items.merge="手动合并";
  return items;
}

// Match unchanged lines in the edited region, then pair adjacent deletions
// and insertions. Bound both the table and the rendered DOM for large notes.
export function pairedLines([local,remote]:Versions){
  if((local?.length??0)+(remote?.length??0)>512*1024)return null;
  const split=(s:string|null)=>s===null?[]:s.replace(/^\uFEFF/,"").split(/\r\n|\n|\r/);
  const a=split(local),b=split(remote);
  if(a.length+b.length>5000)return null;
  const pairs:Pair[]=[];
  const changes:number[]=[];
  let x=0,y=0,m=a.length,n=b.length;
  function equal(){pairs.push({left:x++,right:y++,changed:false});}
  function edit(i:number,j:number){
    if(x!==i||y!==j)changes.push(pairs.length);
    while(x<i||y<j)pairs.push({left:x<i?x++:-1,right:y<j?y++:-1,changed:true});
  }
  while(x<m&&y<n&&a[x]===b[y])equal();
  while(x<m&&y<n&&a[m-1]===b[n-1]){m--;n--;}
  const w=n-y+1;
  if((m-x+1)*w<=1_000_000){
    const table=new Uint16Array((m-x+1)*w),offset=x*w+y;
    for(let i=m-1;i>=x;i--)for(let j=n-1;j>=y;j--){
      const k=i*w+j-offset;
      table[k]=a[i]===b[j]?1+table[k+w+1]:Math.max(table[k+w],table[k+1]);
    }
    let i=x,j=y;
    while(i<m&&j<n){
      const k=i*w+j-offset;
      if(a[i]===b[j]){edit(i,j);equal();i++;j++;}
      else if(table[k+w]>=table[k+1])i++;
      else j++;
    }
  }
  edit(m,n);
  while(x<a.length)equal();
  return {a,b,pairs,changes};
}
