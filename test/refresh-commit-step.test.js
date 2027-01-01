// The "Commit refreshed index if changed" step of .github/workflows/refresh-data.yml, run for
// real (issue #55): its bash, cut from the workflow file, in a throwaway git repo with a bare
// local origin and a stub scripts/auto-release.js. It proves which changes commit, which bump
// the version (and so release), and which set the outputs the deploy step reads. No network:
// the only remote is a folder.

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const WORKFLOW = readFileSync(new URL("../.github/workflows/refresh-data.yml", import.meta.url), "utf8");

/** The step's `run: |` block, de-indented. */
function commitStepScript() {
  const lines = WORKFLOW.split("\n");
  const at = lines.findIndex((l) => l === "      - name: Commit refreshed index if changed");
  assert.ok(at > 0, "the commit step exists");
  const run = lines.findIndex((l, i) => i > at && l === "        run: |");
  const body = [];
  for (let i = run + 1; i < lines.length && !/^ {6}- name: /.test(lines[i]); i++) {
    body.push(lines[i].startsWith("          ") ? lines[i].slice(10) : lines[i].trim() === "" ? "" : lines[i]);
  }
  return body.join("\n");
}

const SCRIPT = commitStepScript();
const hasBash = spawnSync("bash", ["--version"]).status === 0;

// Stub for auto-release.js prepare --soft: logs the call, bumps the version, prints it.
// `unpublished-data` prints catch-up.txt, or "false"; "fail" there makes it exit 1.
const STUB = `import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
if (process.argv[2] === "unpublished-data") {
  const say = existsSync("catch-up.txt") ? readFileSync("catch-up.txt", "utf8") : "false";
  if (say === "fail") process.exit(1);
  process.stdout.write(say);
  process.exit(0);
}
appendFileSync("auto-release-calls.log", process.argv.slice(2).join(" ") + "\\n");
const pkg = JSON.parse(readFileSync("package.json", "utf8"));
pkg.version = "0.7.1";
writeFileSync("package.json", JSON.stringify(pkg) + "\\n");
process.stdout.write("0.7.1");
`;

// noRecord: start from a main with no data/index-build.json, as before issue #95.
function setup({ noRecord = false } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "refresh-commit-"));
  const work = join(dir, "work");
  const origin = join(dir, "origin.git");
  // Ignore the machine's git config (signing, hooks), as a fresh runner would.
  const env = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1" };
  const git = (...args) => {
    const r = spawnSync("git", args, { cwd: work, env, encoding: "utf8" });
    assert.equal(r.status, 0, `git ${args.join(" ")}: ${r.stderr}`);
    return r.stdout.trim();
  };
  mkdirSync(work);
  spawnSync("git", ["init", "-q", "--bare", origin], { env });
  const files = {
    "data/index/json/versions.json": "{}\n",
    "data/index/markdown/charter.md": "# Charter\n",
    "data/changelog.json": "[]\n",
    "CHANGELOG.md": "# Changelog\n",
    "README.md": "# readme\n",
    "data/structure/charter.json": "{}\n",
    "data/fetch-provenance.json": '{"corpora":{}}\n',
    // build-index always writes it, so it exists whenever the step runs (git add fails on a
    // path that matches no file).
    ...(noRecord ? {} : { "data/index-build.json": '{"fingerprint":"base"}\n' }),
    // npm run alt:images (issue #87) keeps these; they are on main from the first one on.
    "data/pictures/rules.json": '{"images":[]}\n',
    "data/pictures/images/aa.png": "png",
    "package.json": '{"name":"x","version":"0.7.0","type":"module"}\n',
    "package-lock.json": "{}\n",
    "server.json": "{}\n",
    "RELEASES.md": "# Releases\n",
    "scripts/auto-release.js": STUB,
    ".gitignore": "auto-release-calls.log\noutput.txt\ncatch-up.txt\n",
  };
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(join(work, name, ".."), { recursive: true });
    writeFileSync(join(work, name), content);
  }
  git("init", "-q", "-b", "main");
  git("config", "user.email", "t@example.com");
  git("config", "user.name", "t");
  git("remote", "add", "origin", origin);
  git("add", "-A");
  git("commit", "-q", "-m", "base");
  git("push", "-q", "origin", "main");

  const runStep = ({ fails = false, autoRelease } = {}) => {
    const output = join(work, "output.txt");
    writeFileSync(output, "");
    const r = spawnSync("bash", ["-c", SCRIPT], { cwd: work, env: { ...env, GITHUB_OUTPUT: output, ...(autoRelease === undefined ? {} : { AUTO_RELEASE: autoRelease }) }, encoding: "utf8" });
    if (fails) assert.notEqual(r.status, 0, "the step should have failed");
    else assert.equal(r.status, 0, `the step failed:\n${r.stdout}\n${r.stderr}`);
    const outputs = Object.fromEntries(
      readFileSync(output, "utf8").split("\n").filter(Boolean).map((l) => l.split("="))
    );
    return { outputs, stdout: r.stdout };
  };
  const calls = () => (existsSync(join(work, "auto-release-calls.log")) ? readFileSync(join(work, "auto-release-calls.log"), "utf8") : "");
  const committed = () => git("show", "--name-only", "--format=", "HEAD").split("\n").sort();
  const write = (name, content) => writeFileSync(join(work, name), content);
  // Makes every later push to origin fail, as a rejected or broken push would.
  const rejectPushes = () => {
    const hook = join(origin, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\necho rejected >&2\nexit 1\n");
    chmodSync(hook, 0o755);
  };
  return { dir, work, git, runStep, calls, committed, write, rejectPushes };
}

const opts = { skip: hasBash ? false : "needs bash" };

test("the download record alone: committed by itself, no version bump, no release, no deploy", opts, () => {
  const r = setup();
  try {
    r.write("data/fetch-provenance.json", '{"corpora":{"rules":{}}}\n');
    const { outputs } = r.runStep();
    assert.deepEqual(outputs, { pushed: "true" }, "pushed, but deploy is not set");
    assert.equal(r.calls(), "", "auto-release.js prepare never ran");
    assert.deepEqual(r.committed(), ["data/fetch-provenance.json"]);
    assert.match(r.git("log", "-1", "--format=%s"), /^chore: refresh site structure and download record \d{4}-\d{2}-\d{2}$/);
    assert.match(readFileSync(join(r.work, "package.json"), "utf8"), /"version":"0\.7\.0"/);
    assert.equal(r.git("rev-parse", "HEAD"), r.git("rev-parse", "origin/main"), "pushed to main");
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("the build record alone (issue #95): new or changed, committed with no release and no deploy", opts, () => {
  // The build code changed but the index it builds did not: only data/index-build.json moves.
  const r = setup({ noRecord: true });
  try {
    r.write("data/index-build.json", '{"fingerprint":"a"}\n'); // the first build creates it
    const { outputs } = r.runStep();
    assert.deepEqual(outputs, { pushed: "true" }, "pushed, but deploy is not set");
    assert.equal(r.calls(), "", "auto-release.js prepare never ran");
    assert.deepEqual(r.committed(), ["data/index-build.json"]);
    r.write("data/index-build.json", '{"fingerprint":"b"}\n');
    assert.deepEqual(r.runStep().outputs, { pushed: "true" });
    assert.deepEqual(r.committed(), ["data/index-build.json"]);
    assert.equal(r.calls(), "");
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("new build code that changes the index: the index and its build record go in the same commit", opts, () => {
  const r = setup();
  try {
    r.write("data/index/json/versions.json", '{"admin_code":{"sha256":"new"}}\n');
    r.write("data/index-build.json", '{"fingerprint":"a"}\n');
    r.runStep();
    assert.deepEqual(r.committed(), ["data/index-build.json", "data/index/json/versions.json", "package.json"]);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("the site structure alone: committed with no release, and the site redeploys", opts, () => {
  const r = setup();
  try {
    r.write("data/structure/charter.json", '{"changed":true}\n');
    const { outputs } = r.runStep();
    assert.deepEqual(outputs, { deploy: "true", pushed: "true" });
    assert.equal(r.calls(), "");
    assert.deepEqual(r.committed(), ["data/structure/charter.json"]);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("the pictures alone (issue #87): new, changed or removed, committed with no release, and the site redeploys", opts, () => {
  const r = setup();
  try {
    r.write("data/pictures/images/bb.gif", "gif");
    r.write("data/pictures/rules.json", '{"images":["bb"]}\n');
    let { outputs } = r.runStep();
    assert.deepEqual(outputs, { deploy: "true", pushed: "true" });
    assert.equal(r.calls(), "", "auto-release.js prepare never ran");
    assert.deepEqual(r.committed(), ["data/pictures/images/bb.gif", "data/pictures/rules.json"]);
    // A picture no longer used is removed by alt:images; the commit records the removal.
    rmSync(join(r.work, "data/pictures/images/aa.png"));
    ({ outputs } = r.runStep());
    assert.deepEqual(outputs, { deploy: "true", pushed: "true" });
    assert.deepEqual(r.committed(), ["data/pictures/images/aa.png"]);
    assert.equal(r.git("ls-files", "data/pictures/images"), "data/pictures/images/bb.gif");
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("new law text: the index, the record and the version bump in one commit, then release and deploy", opts, () => {
  const r = setup();
  try {
    r.write("data/index/json/versions.json", '{"charter":{"currentThrough":"new"}}\n');
    r.write("data/fetch-provenance.json", '{"corpora":{"charter":{}}}\n');
    const { outputs } = r.runStep();
    assert.deepEqual(outputs, { deploy: "true", pushed: "true" });
    assert.equal(r.calls(), "prepare --soft\n", "auto-release.js prepare ran once");
    assert.deepEqual(r.committed(), ["data/fetch-provenance.json", "data/index/json/versions.json", "package.json"]);
    assert.match(r.git("log", "-1", "--format=%s"), /\(release v0\.7\.1\)$/);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("AUTO_RELEASE=off: new law text commits with no prepare, no bump and no prepare_failed, and the site redeploys", opts, () => {
  const r = setup();
  try {
    r.write("data/index/json/versions.json", '{"charter":{"currentThrough":"new"}}\n');
    r.write("data/fetch-provenance.json", '{"corpora":{"charter":{}}}\n');
    const { outputs, stdout } = r.runStep({ autoRelease: "off" });
    assert.deepEqual(outputs, { deploy: "true", pushed: "true" }, "pushed and deployed, prepare_failed not set");
    assert.equal(r.calls(), "", "auto-release.js prepare never ran");
    assert.deepEqual(r.committed(), ["data/fetch-provenance.json", "data/index/json/versions.json"]);
    assert.doesNotMatch(r.git("log", "-1", "--format=%s"), /release v/);
    assert.match(readFileSync(join(r.work, "package.json"), "utf8"), /"version":"0\.7\.0"/);
    assert.match(stdout, /paused by AUTO_RELEASE=off/);
    assert.equal(r.git("rev-parse", "HEAD"), r.git("rev-parse", "origin/main"), "pushed to main");
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("AUTO_RELEASE set to anything but off, or empty (as an unset variable arrives): releases as usual", opts, () => {
  for (const autoRelease of ["", "on", "OFF"]) {
    const r = setup();
    try {
      r.write("data/index/json/versions.json", '{"charter":{"currentThrough":"new"}}\n');
      r.runStep({ autoRelease });
      assert.equal(r.calls(), "prepare --soft\n", `prepare ran for AUTO_RELEASE=${JSON.stringify(autoRelease)}`);
      assert.match(r.git("log", "-1", "--format=%s"), /\(release v0\.7\.1\)$/);
    } finally {
      rmSync(r.dir, { recursive: true, force: true });
    }
  }
});

test("nothing changed: no commit and no outputs", opts, () => {
  const r = setup();
  try {
    const before = r.git("rev-parse", "HEAD");
    const { outputs, stdout } = r.runStep();
    assert.deepEqual(outputs, {});
    assert.match(stdout, /no change after rebuild/);
    assert.equal(r.git("rev-parse", "HEAD"), before);
    assert.equal(r.calls(), "");
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("nothing changed, but main has data npm does not (#133): this run bumps and releases it", opts, () => {
  const r = setup();
  try {
    r.write("catch-up.txt", "true");
    const { outputs } = r.runStep();
    assert.equal(outputs.pushed, "true");
    assert.equal(r.calls(), "prepare --soft\n");
    assert.deepEqual(r.committed(), ["package.json"]);
    assert.match(r.git("log", "-1", "--format=%s"), /data already on main, not released before \(release v0\.7\.1\)$/);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("main's data cannot be compared with npm's, or releases are paused: no commit; only the first turns the run red", opts, () => {
  const r = setup();
  try {
    const before = r.git("rev-parse", "HEAD");
    r.write("catch-up.txt", "fail");
    assert.deepEqual(r.runStep().outputs, { prepare_failed: "true" });
    r.write("catch-up.txt", "true");
    assert.deepEqual(r.runStep({ autoRelease: "off" }).outputs, {});
    assert.equal(r.git("rev-parse", "HEAD"), before);
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});

test("a push that fails sets no deploy (or pushed) output, so the deploy step cannot run", opts, () => {
  const r = setup();
  try {
    r.rejectPushes();
    r.write("data/structure/charter.json", '{"changed":true}\n');
    assert.deepEqual(r.runStep({ fails: true }).outputs, {}, "structure change, failed push: no outputs");

    const r2 = setup();
    try {
      r2.rejectPushes();
      r2.write("data/index/json/versions.json", '{"charter":{"currentThrough":"new"}}\n');
      assert.deepEqual(r2.runStep({ fails: true }).outputs, {}, "index change, failed push: no outputs");
    } finally {
      rmSync(r2.dir, { recursive: true, force: true });
    }
  } finally {
    rmSync(r.dir, { recursive: true, force: true });
  }
});
