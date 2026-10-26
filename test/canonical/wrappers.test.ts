import { test, expect } from "bun:test"
import { normalizeCommand } from "../../src/normalize"

// Wrapped git commands: the wrapper's own flags/positionals/assignments are
// peeled, and the inner command canonicalizes to `git <subcommand>`.
test("wrapper commands strip their own options and canonicalize git", async () => {
  expect(await normalizeCommand("sudo git push")).toBe("git push")
  expect(await normalizeCommand("sudo -u root git push")).toBe("git push")
  expect(await normalizeCommand("sudo -E -n git push -f")).toBe("git push -f")
  expect(await normalizeCommand("command git push")).toBe("git push")
  expect(await normalizeCommand("env git push")).toBe("git push")
  expect(await normalizeCommand("env -i git push")).toBe("git push")
  expect(await normalizeCommand("env VAR=1 git push")).toBe("git push")
  expect(await normalizeCommand("timeout 5s git push")).toBe("git push")
  expect(await normalizeCommand("nice -n 10 git push")).toBe("git push")
  expect(await normalizeCommand("nohup git push")).toBe("git push")
  expect(await normalizeCommand("time -p git push")).toBe("git push")
  expect(await normalizeCommand("xargs git commit")).toBe("git commit")
})

test("assignment prefixes are peeled before the command", async () => {
  expect(await normalizeCommand("VAR=1 git push")).toBe("git push")
  expect(await normalizeCommand("GIT_DIR=/repo git commit -m \"x\"")).toBe("git commit -m \"x\"")
  expect(await normalizeCommand("VAR=1 command git push")).toBe("git push")
})

// `bash -c "…"` carries the inner command as a string value; it is re-parsed
// with the same grammar. Git inner → canonical form; non-git → pass-through.
test("bash -c wrapper re-parses the inner command", async () => {
  expect(await normalizeCommand("bash -c 'git push origin main'")).toBe("git push")
  expect(await normalizeCommand("bash -c \"git commit -m \\\"x\\\"\"")).toBe("git commit -m \"x\"")
  expect(await normalizeCommand("sh -c 'git push'")).toBe("git push")
  expect(await normalizeCommand("sudo bash -c \"git commit -m \\\"x\\\"\"")).toBe("git commit -m \"x\"")
  expect(await normalizeCommand("env -S \"git push origin main\"")).toBe("git push")
})

test("bash -c with a non-git inner command passes through unchanged", async () => {
  expect(await normalizeCommand("bash -c 'npm install'")).toBe("bash -c 'npm install'")
  expect(await normalizeCommand("sudo npm install")).toBe("sudo npm install")
})

// `git_command` node: flags after the subcommand are retained, positionals dropped.
test("git_command keeps subcommand flags", async () => {
  expect(await normalizeCommand("git log --oneline")).toBe("git log --oneline")
  expect(await normalizeCommand("git commit -am \"x\"")).toBe("git commit -am \"x\"")
  expect(await normalizeCommand("git push --set-upstream origin main")).toBe("git push --set-upstream")
})

// Command substitutions inside git values must not be mistaken for extra
// top-level commands (`git -C "$(pwd)" push` still canonicalizes to `git push`).
test("nested command substitutions are not treated as separate commands", async () => {
  expect(await normalizeCommand("git -C \"$(pwd)\" push")).toBe("git push")
  expect(await normalizeCommand("git -C \"$(git rev-parse --show-toplevel)\" push")).toBe("git push")
})

test("env -u strips the variable, not its value", async () => {
  expect(await normalizeCommand("env -u FOO git push")).toBe("git push")
})
