// tauri-utils::platform::bundle_type uses the three-byte NSIS marker.
// Compare the entire executable. Never patch a file on disk.
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const [portable,installed]=process.argv.slice(2);
const reference=await readFile(portable);
const actual=await readFile(installed);
const marker="__TAURI_BUNDLE_TYPE_VAR_UNK";
const offset=reference.indexOf(marker);
assert.ok(offset>=0 && offset===reference.lastIndexOf(marker),"Expected one Tauri bundle marker");
reference.write("NSS",offset+marker.length-3,"ascii");
assert.ok(reference.equals(actual),"Installed executable differs beyond the Tauri NSIS marker");
console.log("W05 NSIS binary verified",createHash("sha256").update(actual).digest("hex"),"marker at",offset+marker.length-3);
