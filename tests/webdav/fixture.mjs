// No source directory or remote URL is accepted.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {F,expected,frozen} from "../sync/fixtures.mjs";

const {performance:_,...manifest}=frozen();
assert.deepEqual(expected(),manifest);
const files=Object.fromEntries(Object.entries(F).map(([name,b])=>[name,b.toString("base64")]));
execFileSync("wsl.exe",["-d","Ubuntu-24.04","--exec","python3","-B","-u",
  "tests/webdav/fixture.py",".m0-test/m40-packages"],{
  stdio:["pipe","inherit","inherit"],input:JSON.stringify(files),windowsHide:true,
});
