// Used by the "Build the iPhone app" workflow (ios.yml).
//   node .github/ios.mjs join              checks the kit mobile/publish-ios.sh uploaded (ios/kit/)
//                                          against sign/ios-pending.json and unpacks it into
//                                          build/ (build/mobile/…). Writes the action, version and
//                                          build number to build/*.txt.
//   node .github/ios.mjs finish <outcome>  writes ios/last-build.json (what publish-ios.sh waits
//                                          for), puts a check's pictures in ios/check/, and removes
//                                          the kit and ios-pending.json.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const pending = JSON.parse(fs.readFileSync("sign/ios-pending.json", "utf8"));
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : null);

if (process.argv[2] === "join") {
  if (!/^[a-z]+$/.test(pending.action) || !/^[\d.]+$/.test(pending.version) || !/^\d+$/.test(pending.build))
    throw new Error("ios-pending.json has an action, version or build number that doesn't look right.");
  const file = path.join("ios", "kit", path.basename(pending.kit.file));
  const all = fs.readFileSync(file);
  if (crypto.createHash("sha256").update(all).digest("hex") !== pending.kit.sha256)
    throw new Error("The kit doesn't match ios-pending.json.");
  fs.mkdirSync("build", { recursive: true });
  execFileSync("tar", ["-xzf", file, "-C", "build"], { stdio: "inherit" });
  fs.writeFileSync("build/action.txt", pending.action + "\n");
  fs.writeFileSync("build/version.txt", pending.version + "\n");
  fs.writeFileSync("build/build.txt", pending.build + "\n");
  console.log(`Unpacked the kit of Tallkeep for iPhone ${pending.version} (${pending.build}): ${pending.action}.`);
} else if (process.argv[2] === "finish") {
  const ok = process.argv[3] === "success";
  const out = path.join("build", "out");
  const log = read("build/log.txt");
  const info = {
    version: pending.version,
    build: pending.build,
    action: pending.action,
    ok,
    date: new Date().toISOString(),
    xcode: read(path.join(out, "xcode.txt"))?.split("\n").join(", ") ?? null,
    simulator: read(path.join(out, "simulator.txt")),
    // testflight: the identifier, certificate and profile Apple has for the app.
    ...(fs.existsSync(path.join(out, "signing.json")) ? { signing: JSON.parse(read(path.join(out, "signing.json"))) } : {}),
    run: process.env.RUN_URL ?? null,
    // Which of GitHub's Macs built it (macos-15 is an Apple-chip Mac, macos-15-intel an Intel one).
    runner: process.env.RUNNER_KIND ?? null,
    // What went wrong, in the build's own words.
    ...(ok ? {} : { errors: read(path.join(out, "errors.txt"))?.split("\n").slice(0, 40) ?? [], logEnd: log?.split("\n").slice(-40) ?? [] }),
  };
  if (pending.action === "check") {
    fs.rmSync(path.join("ios", "check"), { recursive: true, force: true });
    const pictures = fs.existsSync(out) ? fs.readdirSync(out).filter((f) => f.endsWith(".jpg")) : [];
    if (pictures.length) {
      fs.mkdirSync(path.join("ios", "check"), { recursive: true });
      for (const f of pictures) fs.copyFileSync(path.join(out, f), path.join("ios", "check", f));
    }
    info.pictures = pictures;
  }
  fs.mkdirSync("ios", { recursive: true });
  fs.writeFileSync(path.join("ios", "last-build.json"), JSON.stringify(info, null, 2) + "\n");
  fs.rmSync(path.join("ios", "kit"), { recursive: true, force: true });
  fs.rmSync(path.join("ios", "claim.json"), { force: true });
  fs.rmSync("sign/ios-pending.json", { force: true });
  if (fs.existsSync("sign") && !fs.readdirSync("sign").length) fs.rmSync("sign", { recursive: true });
  fs.rmSync("build", { recursive: true, force: true });
  console.log(`${pending.action} ${ok ? "done" : "failed"}: Tallkeep for iPhone ${pending.version} (${pending.build}).`);
} else throw new Error("Use: join | finish <outcome>");
