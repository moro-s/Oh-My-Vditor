// Run from the repository root after npm run build. Test the desktop save
// commands with deterministic choices, without driving any system dialogs.
import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { join, resolve, basename } from "node:path";

await mkdir(".m0-test",{recursive:true});
const scratch=await mkdtemp(resolve(".m0-test/picker-"));
const crate=join(scratch,"src-tauri");
const fixture=basename(scratch)+"-files";
const env={...process.env, OMV_FIXTURE_DIR:resolve(".m0-test",fixture),
  CARGO_TARGET_DIR:resolve("src-tauri/target")};
for (const part of ["Cargo.toml","Cargo.lock","src","build.rs","capabilities","icons","tauri.conf.json"]) {
  await cp(join("src-tauri",part),join(crate,part),{recursive:true});
}
await cp("dist",join(scratch,"dist"),{recursive:true});
const manifest=join(crate,"Cargo.toml");
await writeFile(manifest,(await readFile(manifest,"utf8")).replace("[package]","[package]\nautobins = false")+
  '\n[[bin]]\nname = "picker-flow"\npath = "src/main.rs"\n');
const main=join(crate,"src/main.rs");
await writeFile(main,(await readFile("tests/picker-fixture.rs","utf8")).replace(/^\uFEFF/,"")+"\n"+await readFile(main,"utf8"));
execFileSync("cargo",["build","--release","--locked","--features","custom-protocol","--bin","picker-flow","--manifest-path",manifest],{stdio:"inherit",env});
const exe=join(scratch,"picker-flow.exe");
await cp(join(env.CARGO_TARGET_DIR,"release","picker-flow.exe"),exe);
execFileSync(process.execPath,["tests/native.mjs",fixture],{stdio:"inherit",env:{...env,M0_TEST_EXE:exe}});
