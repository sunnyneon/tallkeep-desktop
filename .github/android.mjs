// Used by the "Build the Android app" workflow (android.yml).
//   node .github/android.mjs join              checks the kit mobile/publish-android.sh uploaded
//                                              (android/kit/) against sign/android-pending.json and
//                                              unpacks it into build/ (build/mobile/…). Writes the
//                                              action, version and build number to build/*.txt.
//   node .github/android.mjs finish <outcome>  writes android/last-build.json (what
//                                              publish-android.sh waits for), puts a check's
//                                              pictures in android/check/ and its test copy in
//                                              android/tallkeep-test.apk, puts a Google Play build
//                                              (.aab, .apk) in android/, and removes the kit and
//                                              android-pending.json.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { execFileSync } from "node:child_process";

const pending = JSON.parse(fs.readFileSync("sign/android-pending.json", "utf8"));
const read = (f) => (fs.existsSync(f) ? fs.readFileSync(f, "utf8").trim() : null);
const json = (f) => {
  try {
    return JSON.parse(read(f));
  } catch {
    return null;
  }
};

if (process.argv[2] === "join") {
  if (!/^(check|play)$/.test(pending.action) || !/^[\d.]+$/.test(pending.version) || !/^\d+$/.test(pending.build))
    throw new Error("android-pending.json has an action, version or build number that doesn't look right.");
  const file = path.join("android", "kit", path.basename(pending.kit.file));
  const all = fs.readFileSync(file);
  if (crypto.createHash("sha256").update(all).digest("hex") !== pending.kit.sha256)
    throw new Error("The kit doesn't match android-pending.json.");
  fs.mkdirSync("build", { recursive: true });
  execFileSync("tar", ["-xzf", file, "-C", "build"], { stdio: "inherit" });
  fs.writeFileSync("build/action.txt", pending.action + "\n");
  fs.writeFileSync("build/version.txt", pending.version + "\n");
  fs.writeFileSync("build/build.txt", pending.build + "\n");
  console.log(`Unpacked the kit of Tallkeep for Android ${pending.version} (${pending.build}): ${pending.action}.`);
} else if (process.argv[2] === "finish") {
  const ok = process.argv[3] === "success";
  const out = path.join("build", "out");
  const log = read(path.join(out, "log.txt"));
  const files = fs.existsSync(out) ? fs.readdirSync(out) : [];
  const info = {
    version: pending.version,
    build: pending.build,
    action: pending.action,
    ok,
    date: new Date().toISOString(),
    java: read(path.join(out, "java.txt"))?.split("\n")[0] ?? null,
    run: process.env.RUN_URL ?? null,
    // What went wrong, in the build's own words.
    ...(ok ? {} : { errors: read(path.join(out, "errors.txt"))?.split("\n").slice(0, 40) ?? [], logEnd: log?.split("\n").slice(-40) ?? [] }),
  };
  fs.mkdirSync("android", { recursive: true });
  if (pending.action === "check") {
    info.emulator = read(path.join(out, "emulator.txt"))?.split("\n").join(", ") ?? null;
    // What the page said when asked what the app gave it, and when it saved a file and printed.
    info.page = { ...json(path.join(out, "page.json")), ...json(path.join(out, "page-save.json")), ...json(path.join(out, "page-print.json")) };
    info.appLog = read(path.join(out, "logcat.txt"))?.split("\n").slice(-20) ?? [];
    fs.rmSync(path.join("android", "check"), { recursive: true, force: true });
    const pictures = files.filter((f) => f.endsWith(".jpg") || f.endsWith(".png"));
    if (pictures.length) {
      fs.mkdirSync(path.join("android", "check"), { recursive: true });
      for (const f of pictures) fs.copyFileSync(path.join(out, f), path.join("android", "check", f));
    }
    info.pictures = pictures;
    if (files.includes("tallkeep-test.apk")) {
      fs.copyFileSync(path.join(out, "tallkeep-test.apk"), path.join("android", "tallkeep-test.apk"));
      info.testCopy = "android/tallkeep-test.apk";
    }
  }
  if (pending.action === "play") {
    info.signedBy = read(path.join(out, "signing.txt"))?.split("\n") ?? null;
    const built = files.filter((f) => /^Tallkeep-[\d.]+-\d+\.(aab|apk)$/.test(f));
    if (ok && built.length) {
      // Only the newest Google Play build is kept here.
      for (const f of fs.readdirSync("android")) if (/^Tallkeep-.*\.(aab|apk)$/.test(f)) fs.rmSync(path.join("android", f));
      for (const f of built) fs.copyFileSync(path.join(out, f), path.join("android", f));
      info.files = built.map((f) => `android/${f}`);
    }
  }
  fs.writeFileSync(path.join("android", "last-build.json"), JSON.stringify(info, null, 2) + "\n");
  fs.rmSync(path.join("android", "kit"), { recursive: true, force: true });
  fs.rmSync("sign/android-pending.json", { force: true });
  if (fs.existsSync("sign") && !fs.readdirSync("sign").length) fs.rmSync("sign", { recursive: true });
  fs.rmSync("build", { recursive: true, force: true });
  console.log(`${pending.action} ${ok ? "done" : "failed"}: Tallkeep for Android ${pending.version} (${pending.build}).`);
} else throw new Error("Use: join | finish <outcome>");
