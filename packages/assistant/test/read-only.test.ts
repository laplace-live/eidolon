// Which commands a task runs without anyone asked, on a real home and folder: the ones that only
// look, and never one that could write, run something else or read the owner's keys.
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, test } from "vitest";
import { FolderPolicy } from "../src/policy.ts";
import { isReadOnlyCommand } from "../src/read-only.ts";

const root = mkdtempSync(join(tmpdir(), "read-only-"));
afterAll(() => rmSync(root, { recursive: true, force: true }));

const home = join(root, "home");
const folder = join(home, "projects", "app");
const dataHome = join(home, ".laplace", "eidolon");
const other = join(root, "other");
/** Another project of the owner's, with its keys at its top. */
const project = join(home, "projects", "site");
for (const dir of [
  join(folder, "src"),
  join(home, ".ssh"),
  join(dataHome, "personas"),
  other,
  join(project, "src"),
]) {
  mkdirSync(dir, { recursive: true });
}
for (const file of [
  join(folder, "a.txt"),
  join(home, ".ssh", "id_ed25519"),
  join(dataHome, "credentials.json"),
  join(project, ".env"),
  join(project, "src", "main.ts"),
]) {
  writeFileSync(file, "");
}
symlinkSync(join(home, ".ssh"), join(folder, "src", "keys"));
symlinkSync(join(folder, "src"), join(other, "linked"));

const policy = new FolderPolicy({ folder, grants: [], home, dataHome });
const looks = (line: string) => isReadOnlyCommand(line, policy);
/** A task's folder is home unless it was given one. */
const atHome = new FolderPolicy({ folder: home, grants: [], home, dataHome });

describe("a command that only looks", () => {
  test.each([
    "ls -la",
    "date; ls -la",
    "TZ=America/New_York date",
    "cd src && ls | head",
    `cd ${other} && cat notes.md`,
    "cat a.txt 2>/dev/null || echo missing",
    "cd src && ls || echo none; cat a.txt",
    "cat a.txt |\n  head -n 3",
    "ls missing > /dev/null 2>&1; echo done",
    "grep -rn 'TODO: fix' src",
    "grep -rn foo .",
    'grep -c "a b" a.txt # how many',
    "rg -n foo src",
    "sed -n '10,20p' a.txt",
    "head -n 5 a.txt | tail -1",
    "find . -name '*.ts' -print",
    "find src -type f | sort -u | wc -l",
    "wc -l *.txt",
    "sort *.txt",
    "grep -rn foo --include=*.ts src",
    "grep -rn foo ../site/src",
    "cat ../site/src/*.ts",
    "ls -la ~/projects/site",
    "command -v node",
    "node --version",
    "which node npm",
    "ps aux | grep node",
    "[ -f a.txt ] && echo yes",
    "jq -r '.name' package.json",
    "printf '%s\\n' done",
    "grep '~x' a.txt",
    "test -d src",
    "ls ~/projects",
    "cat ../../projects/app/a.txt",
    "ls \\\n  -la",
    `ls ${dataHome}`,
    `cat ${dataHome}/settings.yaml`,
    "echo 'rm -rf ~'",
  ])("%s", async (line) => {
    expect(await looks(line)).toBe(true);
  });

  test.each([
    ["cd projects/app && grep -rn foo .", true],
    ["cd projects/app; grep -rn foo .", true],
    ["test -d x && cd projects/app; grep -rn foo .", false],
    ["grep -rn foo .", false],
  ])("from home: %s", async (line, runs) => {
    expect(await isReadOnlyCommand(line, atHome)).toBe(runs);
  });
});

describe("a command that may do more is left to the task's level", () => {
  test.each([
    "",
    "rm -rf src",
    "ls > out.txt",
    "ls >> out.txt",
    "echo hi 2> log",
    "ls &",
    "ls |& tee x",
    "> /dev/null && ls",
    "cat 'a\u00a0b'",
    "cat <<EOF\nhi\nEOF",
    "cat < a.txt",
    "echo $HOME",
    'echo "$(rm x)"',
    "echo `rm x`",
    "diff <(ls) <(ls src)",
    "(ls)",
    "{ ls; }",
    "ls 'unclosed",
    "FOO=1 ls",
    "PATH=. ls",
    "find . -exec rm {} +",
    "find . -name x -delete",
    "find . -fprint out",
    "sort -o out a.txt",
    "sort -uo out a.txt",
    "sort --o=out a.txt",
    "sort --co=./run a.txt",
    // Before 5.2, bash finds `..` with each.
    "ls .*",
    "ls .?",
    "ls ./.[.]",
    "ls ..*",
    "file --co",
    "file -0C",
    "printf -v 'a[$(rm x)]' y",
    "[ -v 'a[$(rm x)]' ]",
    "test -v 'a[$(rm x)]'",
    "jq -f filter.jq a.json",
    "uniq a.txt out",
    "uniq - out",
    "uniq *.txt",
    "mdls -plist out a.txt",
    "mdls --p out a.txt",
    "sed -i s/a/b/ a.txt",
    "sed -n 5p -i a.txt",
    "sed -n 'w out' a.txt",
    // A repository's own config can have it run a program.
    "git status",
    "git log --oneline -5",
    "rg --pre ./run foo",
    "python3 -c 'print(1)'",
    "curl https://example.com",
    "./ls",
    "src/tool --version",
    "pnpm --version",
    "node --version --eval x",
    "command ls",
    "ps eww",
    "ps -E",
    "ps auxwwE",
    "ps -o pid,environ",
    "xargs ls",
    "tee out",
  ])("%s", async (line) => {
    expect(await looks(line)).toBe(false);
  });
});

describe("nor does one that could read a key run by itself", () => {
  test.each([
    "cat ~/.ssh/id_ed25519",
    "cat ~/.s*/id*",
    "cat src/keys/id_ed25519",
    "cat src/*",
    "grep -r x src/*",
    // Each goes on through the links it finds.
    "grep -R x src",
    "rg -L x src",
    "diff -r src /tmp",
    "ls ~/.ssh",
    "cat ~/projects/site/.env",
    "cat ../site/.e*",
    "grep -rn KEY ../site",
    "grep -r x ~",
    "cd ~ && grep -r -A 3 KEY",
    "cd ~ && rg KEY",
    "cd ~ && grep -5r KEY",
    "cd ~ && grep --dir=recurse KEY",
    "cd .. && cd .. && grep -rn KEY .",
    "grep --file=../../.ssh/id_ed25519 a.txt",
    "grep -f../../.ssh/id_ed25519 a.txt",
    "diff -r ~ /tmp",
    `cat ${dataHome}/credentials.json`,
    `cat ${dataHome}/*.json`,
    `cd ${dataHome} && cat credentials.json`,
    // Where a `cd` is skipped, the shell stays where it was.
    `cd ${dataHome} || cd ${other}; cat credentials.json`,
    `cd ${dataHome} ||\ncd ${other}; cat credentials.json`,
    `cd ${dataHome}; test -f x && cd ${other}; cat credentials.json`,
    `cd ${dataHome} && date -flocal-token`,
    `jq -n 'import "credentials" as $c {search: "${dataHome}"}; $c'`,
    "file -m src:src/keys/id_ed25519 a.txt",
    "cat /proc/self/environ",
    "cat src/../../../.ssh/id_ed25519",
    "cat ~root/x",
    // The first `cd` fails, and leaves the second command where it was.
    "cd missing; cat a.txt",
    "ls | cd src",
    `cd ${other}/linked && cd .. && cat a.txt`,
  ])("%s", async (line) => {
    expect(await looks(line)).toBe(false);
  });

  test.runIf(process.platform === "linux")("by any process's environment either", async () => {
    expect(await looks("cat /proc/*/environ")).toBe(false);
  });

  test.runIf(process.platform === "darwin")("by macOS's other name for home either", async () => {
    const elsewhere = `/System/Volumes/Data${realpathSync(home)}`;
    expect(await looks(`cat ${elsewhere}/projects/app/a.txt`)).toBe(true);
    expect(await looks(`cat ${elsewhere}/.ssh/id_ed25519`)).toBe(false);
    expect(await looks("grep -r KEY /System/Volumes")).toBe(false);
  });
});
