// Used by the "Sign the Windows installer" workflow (sign.yml).
//   node .github/sign.mjs join     joins the parts publish-release.sh uploaded. A "kit" (the
//                                  Windows programs and the installer script) is unpacked into
//                                  build/, so every program inside gets signed before the installer
//                                  is made. An installer on its own (older releases) goes to out/.
//   node .github/sign.mjs finish   splits the signed out/<file> into parts again, writes
//                                  latest.json (so Tallkeep offers it) and removes older versions.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const PART = 45 * 1024 * 1024; // same size as publish-release.sh (split -b 45M)
const pending = JSON.parse(fs.readFileSync("sign/pending.json", "utf8"));
const dir = `v${pending.version}`;
const out = path.join("out", pending.file);
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const joinParts = (parts, want) => {
  const all = Buffer.concat(parts.map((p) => fs.readFileSync(path.join(dir, p.name))));
  if (sha(all) !== want) throw new Error("The joined file doesn't match pending.json.");
  return all;
};

if (process.argv[2] === "join") {
  fs.mkdirSync("out", { recursive: true });
  if (pending.kit) {
    const kit = joinParts(pending.kit.parts, pending.kit.sha256);
    fs.writeFileSync(pending.kit.file, kit);
    fs.mkdirSync("build", { recursive: true });
    execFileSync("tar", ["-xJf", pending.kit.file, "-C", "build"], { stdio: "inherit" });
    fs.rmSync(pending.kit.file);
    console.log(`Unpacked the kit for Tallkeep ${pending.version} into build/.`);
  } else {
    const all = joinParts(pending.parts, pending.sha256);
    fs.writeFileSync(out, all);
    console.log(`Joined ${pending.parts.length} parts into ${out} (${all.length} bytes).`);
  }
} else if (process.argv[2] === "finish") {
  const exe = fs.readFileSync(out);
  for (const p of [...(pending.parts ?? []), ...(pending.kit?.parts ?? [])])
    fs.rmSync(path.join(dir, p.name), { force: true });
  const parts = [];
  for (let i = 0, n = 0; i < exe.length; i += PART, n++) {
    const piece = exe.subarray(i, i + PART);
    const name = `${pending.file}.part${n}`;
    fs.writeFileSync(path.join(dir, name), piece);
    parts.push({ name, size: piece.length, sha256: sha(piece) });
  }
  const { kit, ...rest } = pending;
  const info = {
    ...rest,
    sha256: sha(exe),
    size: exe.length,
    parts,
    signed: true,
    // Every program inside is signed too (Smart App Control lets it run).
    ...(kit ? { signedInside: true } : {}),
    date: new Date().toISOString(),
  };
  // The Mac part (sign-mac.yml) stays as it is.
  const old = fs.existsSync("latest.json") ? JSON.parse(fs.readFileSync("latest.json", "utf8")) : {};
  if (old.mac) info.mac = old.mac;
  fs.writeFileSync("latest.json", JSON.stringify(info, null, 2) + "\n");
  // A Mac signing waiting its turn keeps its sign/mac-pending.json.
  fs.rmSync("sign/pending.json", { force: true });
  if (fs.existsSync("sign") && !fs.readdirSync("sign").length) fs.rmSync("sign", { recursive: true });
  for (const d of ["out", "build"]) fs.rmSync(d, { recursive: true, force: true });
  for (const d of fs.readdirSync(".")) if (/^v\d/.test(d) && d !== dir) fs.rmSync(d, { recursive: true, force: true });
  console.log(`Signed ${pending.file}: ${parts.length} parts, sha256 ${info.sha256}.`);
} else throw new Error("Use: join | finish");
