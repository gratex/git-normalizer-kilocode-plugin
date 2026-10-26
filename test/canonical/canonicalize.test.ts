import { test, expect } from "bun:test"
import { normalizeCommand } from "../../src/normalize"

// TARGET canonical forms (from git-command-canonicalization.md).
// These are RED against the identity stub — implement normalizeCommand() in
// src/normalize.ts to make them green. After canonicalization, a single
//   "bash": { "git push": "deny", "git commit": "deny" }
// rule must match every row below.
const cases: [raw: string, canonical: string][] = [
  // plain subcommand first (already catchable by git push*/git commit*)
  ["git push", "git push"],
  ["git push origin main", "git push"],
  ["git push -f", "git push -f"],
  ["git push --force origin main", "git push --force"],
  ["git push origin main --force", "git push --force"],
  ["git push --set-upstream origin main", "git push --set-upstream"],

  // global options / -C / wrappers before the subcommand (today need git *)
  ["git -C /tmp/repo push", "git push"],
  ["git -C /tmp/repo push origin main", "git push"],
  ["git -C /tmp/repo push -f", "git push -f"],
  ["git --git-dir=/tmp/repo/.git push", "git push"],
  ["git --work-tree=/tmp/repo push", "git push"],
  ["git -c user.name=ae push", "git push"],
  ["git --color=always push", "git push"],
  ["git --no-pager push", "git push"],
  ["git -P push", "git push"],
  ["command git push", "git push"],
  ["env git push", "git push"],
  ["/usr/bin/git push", "git push"],
  ["git.exe push", "git push"],

  // commit variants
  ["git commit", "git commit"],
  ["git commit -m \"x\"", "git commit -m \"x\""],
  ["git commit -am \"x\"", "git commit -am \"x\""],
  ["git commit --amend", "git commit --amend"],
  ["git commit --amend -m \"x\"", "git commit --amend -m \"x\""],
  ["git commit --no-verify -m \"x\"", "git commit --no-verify -m \"x\""],
  ["git -C /tmp/repo commit -m \"x\"", "git commit -m \"x\""],
  ["git -C /tmp/repo commit --amend", "git commit --amend"],
  ["git --git-dir=/tmp/repo/.git commit", "git commit"],
  ["git --color=always -C /tmp/repo push", "git push"],
]

for (const [raw, canonical] of cases) {
  test(`${JSON.stringify(raw)} → ${JSON.stringify(canonical)}`, async () => {
    expect(await normalizeCommand(raw)).toBe(canonical)
  })
}

// Read-only git commands must survive canonicalization as `git <readonly>` so
// deny rules for push/commit do not block them.
test("read-only git commands still canonicalize to their subcommand", async () => {
  expect(await normalizeCommand("git log --oneline")).toBe("git log --oneline")
  expect(await normalizeCommand("git status")).toBe("git status")
  expect(await normalizeCommand("git -C /tmp/repo status")).toBe("git status")
})
