// Used by the "Sign the Windows installer" workflow (sign.yml).
//   node .github/sign.mjs join     joins v<version>/<file>.partN into out/<file>
//   node .github/sign.mjs finish   splits the signed out/<file> into parts again, writes
//                                  latest.json (so Tallkeep offers it) and removes older versions.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const PART = 45 * 1024 * 1024; // same size as publish-release.sh (split -b 45M)
const pending = JSON.parse(fs.readFileSync("sign/pending.json", "utf8"));
const dir = `v${pending.version}`;
const out = path.join("out", pending.file);
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");

if (process.argv[2] === "join") {
  fs.mkdirSync("out", { recursive: true });
  const bufs = pending.parts.map((p) => fs.readFileSync(path.join(dir, p.name)));
  const all = Buffer.concat(bufs);
  if (sha(all) !== pending.sha256) throw new Error("The joined installer doesn't match pending.json.");
  fs.writeFileSync(out, all);
  console.log(`Joined ${pending.parts.length} parts into ${out} (${all.length} bytes).`);
} else if (process.argv[2] === "finish") {
  const exe = fs.readFileSync(out);
  for (const p of pending.parts) fs.rmSync(path.join(dir, p.name), { force: true });
  const parts = [];
  for (let i = 0, n = 0; i < exe.length; i += PART, n++) {
    const piece = exe.subarray(i, i + PART);
    const name = `${pending.file}.part${n}`;
    fs.writeFileSync(path.join(dir, name), piece);
    parts.push({ name, size: piece.length, sha256: sha(piece) });
  }
  const info = { ...pending, sha256: sha(exe), size: exe.length, parts, signed: true, date: new Date().toISOString() };
  fs.writeFileSync("latest.json", JSON.stringify(info, null, 2) + "\n");
  fs.rmSync("sign", { recursive: true, force: true });
  fs.rmSync("out", { recursive: true, force: true });
  for (const d of fs.readdirSync(".")) if (/^v\d/.test(d) && d !== dir) fs.rmSync(d, { recursive: true, force: true });
  console.log(`Signed ${pending.file}: ${parts.length} parts, sha256 ${info.sha256}.`);
} else throw new Error("Use: join | finish");
