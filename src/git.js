// Git integration: checks whether git can restore a file (so uncommitted/untracked models are
// backed up before in-place overwrite) and lists models changed in --staged or --since REF.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from "node:fs";
import { dirname, extname, join, resolve } from "node:path";
import { EXTENSIONS } from "./models.js";
import { CASELESS, inside, physical, within } from "./paths.js";
import { pathFrom } from "./text.js";

const TIMEOUT = Number(process.env.SLIMMESH_GIT_MS) || 15_000;
const ELSEWHERE = ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_COMMON_DIR", "GIT_OBJECT_DIRECTORY", "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_NAMESPACE"];
const repositories = new Map();
let missing = false;

/**
 * For each file in `files`: `{ committed }` (SHA-256 of the clean committed bytes git can restore)
 * or `{ reason }` explaining why git cannot restore it.
 */
export function restorable(files) {
  const answers = new Map();
  const groups = new Map();

  for (const file of new Set(files)) {
    let real;
    try {
      real = realpathSync.native(file);
    } catch {
      answers.set(file, { reason: "git couldn't check it" });
      continue;
    }
    const repo = nearest(dirname(real));
    if (!repo) {
      answers.set(file, { reason: "not in a git repository" });
      continue;
    }
    const list = groups.get(repo) ?? [];
    list.push({ file, real });
    groups.set(repo, list);
  }

  for (const [repo, items] of groups) {
    const top = runGit(repo, ["rev-parse", "--show-toplevel"]);
    if (top.error) {
      for (const { file } of items) answers.set(file, { reason: top.error });
      continue;
    }
    const root = physical(resolve(top.stdout.trim()));
    for (const { file, real } of items) {
      if (!inside(root, real)) {
        answers.set(file, { reason: "outside git repository" });
        continue;
      }
      const rel = pathFrom(root, real);
      const status = runGit(root, ["status", "--porcelain", "--untracked-files=all", "--", `:(literal)${rel}`]);
      if (status.error) {
        answers.set(file, { reason: status.error });
        continue;
      }
      if (status.stdout.trim() !== "") {
        answers.set(file, { reason: "modified, staged, or untracked" });
        continue;
      }
      const head = runGit(root, ["cat-file", "-e", `HEAD:${rel}`]);
      if (head.error) {
        answers.set(file, { reason: "not committed at HEAD" });
        continue;
      }
      try {
        const hash = createHash("sha256").update(readFileSync(real)).digest("hex");
        answers.set(file, { committed: hash });
      } catch {
        answers.set(file, { reason: "unreadable" });
      }
    }
  }
  return answers;
}

/**
 * Lists `.glb` and `.gltf` files added or modified in git (`--staged` or `--since REF`),
 * relative to `cwd`.
 */
export function changedModels(cwd, { staged = false, since, inputs = [] } = {}) {
  cwd = resolve(cwd);
  const top = runGit(cwd, ["rev-parse", "--show-toplevel"], true);
  if (top.error) return { error: top.error };
  const root = physical(resolve(top.stdout.trim()));
  const inScope = scopeMatcher(cwd, inputs);

  let diff;
  if (staged) {
    diff = runGit(root, ["diff", "--cached", "--name-only", "-z", "--diff-filter=ACMR", "--"], true);
  } else {
    if (!since || since.startsWith("-")) return { error: `invalid git revision ${since ?? ""}`.trim() };
    if (since.includes("..")) {
      diff = runGit(root, ["diff", "--name-only", "-z", "--diff-filter=ACMR", since, "--"], true);
      if (diff.error) return { error: `unknown git revision ${since}` };
    } else {
      const verified = runGit(root, ["rev-parse", "--verify", "--end-of-options", `${since}^{commit}`], true);
      if (verified.error) return { error: `unknown git revision ${since}` };
      const base = runGit(root, ["merge-base", "--", since, "HEAD"], true, [0, 1]);
      const from = !base.error && base.stdout.trim() ? base.stdout.trim() : verified.stdout.trim();
      diff = runGit(root, ["diff", "--name-only", "-z", "--diff-filter=ACMR", from, "--"], true);
    }
  }
  if (diff.error) return { error: diff.error };

  const seen = new Set();
  const files = [];
  const here = physical(cwd);
  for (const name of diff.stdout.split("\0")) {
    if (!name || !EXTENSIONS.includes(extname(name).toLowerCase())) continue;
    const full = join(root, name);
    try {
      if (!statSync(full).isFile()) continue;
    } catch {
      continue;
    }
    const disk = physical(full);
    if (!inScope(disk) || seen.has(disk)) continue;
    seen.add(disk);
    files.push(pathFrom(here, disk));
  }
  return { files };
}

function scopeMatcher(cwd, inputs) {
  const here = physical(cwd);
  const fold = (p) => (CASELESS ? p.toLowerCase() : p);
  const targets = (inputs.length ? inputs : ["."]).map((input) => {
    const spelled = resolve(cwd, input);
    const real = existsSync(spelled) ? physical(spelled) : resolve(here, pathFrom(cwd, spelled));
    return fold(real);
  });
  return (candidate) => {
    const folded = fold(existsSync(candidate) ? physical(candidate) : candidate);
    return targets.some((target) => within(target, folded));
  };
}

function nearest(dir) {
  if (!repositories.has(dir)) {
    let here = false;
    try {
      lstatSync(join(dir, ".git"));
      here = true;
    } catch {
      // keep walking
    }
    const parent = dirname(dir);
    repositories.set(dir, here ? dir : parent === dir ? null : nearest(parent));
  }
  return repositories.get(dir);
}

function runGit(cwd, args, keepEnv = false, statuses = [0]) {
  if (missing) return { error: "git couldn't be run" };
  const env = { ...process.env, LC_ALL: "C" };
  if (!keepEnv) for (const name of ELSEWHERE) delete env[name];
  const res = spawnSync("git", ["-C", cwd, ...args], {
    env,
    encoding: "utf8",
    timeout: TIMEOUT,
    maxBuffer: 64e6,
    windowsHide: true,
  });
  if (res.error?.code === "ETIMEDOUT") return { error: "git took too long" };
  if (res.error) {
    if (res.error.code === "ENOENT") missing = true;
    return { error: "git couldn't be run" };
  }
  if (!statuses.includes(res.status)) {
    return { error: /not a git repository/i.test(res.stderr) ? "not in a git repository" : "git couldn't check it" };
  }
  return { stdout: res.stdout };
}
