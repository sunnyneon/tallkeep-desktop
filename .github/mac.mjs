// Used by the "Sign the Mac app" workflow (sign-mac.yml).
//   node .github/mac.mjs join      joins each kit desktop/publish-mac.sh uploaded (mac/kit/) and
//                                  unpacks it into build/<arch>/ (Tallkeep.app, entitlements,
//                                  version). Prints the arches, one per line, to build/arches.txt.
//   node .github/mac.mjs finish    splits each signed, notarized out/<file>.dmg into parts in
//                                  mac/v<version>/, adds them to latest.json under "mac" (the
//                                  Windows part of latest.json stays as it is) and removes the kits
//                                  and Mac versions nobody is offered any more.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const PART = 45 * 1024 * 1024;
const pending = JSON.parse(fs.readFileSync("sign/mac-pending.json", "utf8"));
const V = pending.version;
const sha = (buf) => crypto.createHash("sha256").update(buf).digest("hex");
const dmgName = (arch) => `Tallkeep-${V}-mac-${arch}.dmg`;

if (process.argv[2] === "join") {
  fs.mkdirSync("build", { recursive: true });
  for (const kit of pending.kits) {
    const all = Buffer.concat(kit.parts.map((p) => fs.readFileSync(path.join("mac", "kit", p.name))));
    if (sha(all) !== kit.sha256) throw new Error(`The ${kit.arch} kit doesn't match mac-pending.json.`);
    const dir = path.join("build", kit.arch);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join("build", kit.file), all);
    execFileSync("tar", ["-xzf", path.join("build", kit.file), "-C", dir], { stdio: "inherit" });
    fs.rmSync(path.join("build", kit.file));
    const have = fs.readFileSync(path.join(dir, "version.txt"), "utf8").trim();
    if (have !== V) throw new Error(`The ${kit.arch} kit is version ${have}, not ${V}.`);
    console.log(`Unpacked the ${kit.arch} kit of Tallkeep ${V} into ${dir}.`);
  }
  fs.writeFileSync("build/arches.txt", pending.kits.map((k) => k.arch).join("\n") + "\n");
} else if (process.argv[2] === "finish") {
  const latest = JSON.parse(fs.readFileSync("latest.json", "utf8"));
  const mac = { ...(latest.mac ?? {}) };
  const dir = path.join("mac", `v${V}`);
  fs.mkdirSync(dir, { recursive: true });
  for (const { arch } of pending.kits) {
    const file = dmgName(arch);
    const dmg = fs.readFileSync(path.join("out", file));
    for (const f of fs.readdirSync(dir)) if (f.startsWith(`${file}.part`)) fs.rmSync(path.join(dir, f));
    const parts = [];
    for (let i = 0, n = 0; i < dmg.length; i += PART, n++) {
      const piece = dmg.subarray(i, i + PART);
      const name = `${file}.part${n}`;
      fs.writeFileSync(path.join(dir, name), piece);
      parts.push({ name, size: piece.length, sha256: sha(piece) });
    }
    mac[arch] = {
      version: V,
      file,
      path: dir.split(path.sep).join("/"),
      sha256: sha(dmg),
      size: dmg.length,
      parts,
      signed: true,
      notarized: true,
      date: new Date().toISOString(),
    };
    console.log(`Tallkeep ${V} for Mac (${arch}): ${parts.length} parts, sha256 ${mac[arch].sha256}.`);
  }
  latest.mac = mac;
  fs.writeFileSync("latest.json", JSON.stringify(latest, null, 2) + "\n");
  // Keep only the Mac versions latest.json offers.
  const keep = new Set(Object.values(mac).map((m) => m.path));
  for (const d of fs.readdirSync("mac"))
    if (d !== "kit" && !keep.has(`mac/${d}`)) fs.rmSync(path.join("mac", d), { recursive: true, force: true });
  fs.rmSync(path.join("mac", "kit"), { recursive: true, force: true });
  fs.rmSync("sign/mac-pending.json", { force: true });
  if (fs.existsSync("sign") && !fs.readdirSync("sign").length) fs.rmSync("sign", { recursive: true });
  for (const d of ["out", "build"]) fs.rmSync(d, { recursive: true, force: true });
} else throw new Error("Use: join | finish");
