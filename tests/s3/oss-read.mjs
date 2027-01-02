// Isolated interactive WebView without Playwright, CDP, screenshots or network traces.
import {execFileSync,spawn} from "node:child_process";
import {mkdir,mkdtemp,rm,readdir} from "node:fs/promises";
import {createInterface} from "node:readline";
import {once} from "node:events";
import {randomUUID} from "node:crypto";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {register} from "../m2/stage24.mjs";
const write=process.argv.includes("--write");
if(!process.argv.includes("--interactive"))throw Error("Interactive, authorized OSS test only");
const remember=process.argv.includes("--remember"),reuse=process.argv.includes("--reuse");
if((remember||reuse)&&(!write||!process.argv.includes("--compatible")||remember===reuse))throw Error("Use --write --compatible with either --remember or --reuse");
const build=execFileSync("cargo",["test","--offline","--locked","--bin","oh-my-vditor",
  "--manifest-path","src-tauri/Cargo.toml","--no-run","--message-format=json-render-diagnostics"],
  {encoding:"utf8",maxBuffer:16*1024*1024});
const worker=build.trim().split(/\r?\n/).map(x=>JSON.parse(x)).find(x=>x.profile?.test&&x.executable).executable;
const id=randomUUID(),profile=join(tmpdir(),"omv-test-"+id);
await mkdir(profile);
try{
  const a=await mkdtemp(join(profile,"oss-"));
  await register(profile,{a});
  const env={...process.env,OMV_TEST_PROFILE:id,OMV_OSS_READ_ONLY:"1",WEBVIEW2_USER_DATA_FOLDER:join(profile,"web"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS:"--proxy-server=http://127.0.0.1:9 --disable-background-networking --disable-features=msEdgePasswordManager"};
  delete env.OMV_OSS_TEST_WRITE;
  delete env.OMV_OSS_PROFILE;
  if(remember||reuse)env.OMV_OSS_PROFILE=reuse?"reuse":"remember";
  if(write){
    delete env.OMV_OSS_READ_ONLY;
    env.OMV_OSS_TEST_WRITE=process.argv.includes("--compatible")?"omv-test-pair":"omv-test";
  }
  delete env.OMV_TEST_DAV_CA;
  delete env.WEBVIEW2_PIPE_FOR_SCRIPT_DEBUGGER;
  const child=spawn(worker,["--exact","--ignored",reuse?"library::dav::s3::oss_fixture::saved_oss_pair":"library::exchange::tests::je_desktop_worker","--nocapture"],
    {windowsHide:true,env,stdio:["ignore","pipe","ignore"]});
  console.log("OSS worker",child.pid);
  let passed=false;
  createInterface({input:child.stdout}).on("line",line=>{
    if(line==="OSS result pair-ok")passed=true;
    if(/^OSS (result [a-z-]+|run [a-f0-9-]{36}|step [a-z-]+ [0-9]{3}|verified [1-4] [a-f0-9]{64} [a-f0-9]{64})$/.test(line))console.log(line);
  });
  const [exit]=await once(child,"exit");
  if(exit!==0)throw Error("OSS worker interrupted");
  if((await readdir(profile)).some(f=>/^dav-v1-.*\.json$/.test(f)))throw Error("unexpected binding");
  console.log("OSS no binding");
  if(process.argv.includes("--compatible")&&!passed)throw Error("OSS compatibility not verified");
}finally{await rm(profile,{recursive:true,force:true,maxRetries:10,retryDelay:250});}
