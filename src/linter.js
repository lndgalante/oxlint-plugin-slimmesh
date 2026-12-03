// Detects whether the rule is running inside an editor language server, ESLint, or CLI,
// and whether stdout is machine-readable (JSON/SARIF/etc.).

/** Whether an editor language server started this process. */
export function editor(argv = process.argv, env = process.env) {
  const script = (argv[1] ?? "").split(/[\\/]node_modules[\\/]/);
  const path = script.length > 1 ? script.at(-1) : script[0].split(/[\\/]/).at(-1);
  return argv.includes("--lsp") || /eslintServer|language-?serv(?:er|ice)|eslint_d/i.test(path) || env.ELECTRON_RUN_AS_NODE === "1";
}

/** Extracts `-f` / `--format` value from linter CLI argv, if any. */
export function format(args = process.argv) {
  const at = args.findIndex((arg) => arg === "-f" || arg === "--format");
  if (at >= 0) return args[at + 1];
  return args.map((arg) => /^(?:--format=|-f=?)(.+)$/.exec(arg)?.[1]).find((value) => value !== undefined);
}

const MACHINE = new Set(["json", "json-with-metadata", "checkstyle", "junit", "sarif", "gitlab"]);

/** Whether human-readable summary lines on stderr are appropriate. */
export function forPeople(args = process.argv) {
  return !args.includes("--quiet") && !MACHINE.has(format(args));
}

export const EDITOR = editor(process.argv, process.env);
export const NO_INLINE_CONFIG = process.argv.includes("--no-inline-config");
