/**
 * Canonical `.zcode/.gitignore`.
 *
 * ZCode stores an absolute, machine-local plugin path in
 * `.zcode/config.json`, and both `.zcode/hooks/` and `.zcode/plugins/` are
 * regenerated per checkout and CLI version. None of them belong in git.
 *
 * This file is a Phronia-owned template: `init` writes it, `update` diffs it,
 * and `doctor` repairs a missing copy. It is also the single source of truth
 * for the dogfood `.zcode/.gitignore` in this repository.
 */

export const ZCODE_GITIGNORE_PATH = ".zcode/.gitignore";

export const ZCODE_GITIGNORE = `# ZCode requires an absolute, machine-local plugin path in config.json.
# These files are generated per checkout by \`phronia init\` / \`phronia update\`;
# do not commit one machine's registration to the repository.
config.json
hooks/
plugins/
`;
