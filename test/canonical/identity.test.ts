import { test, expect } from "bun:test"
import { normalizeCommand } from "../../src/normalize"

// Pass-through contract: non-git commands (and bare git without a subcommand)
// must survive normalization unchanged.
test("non-git commands must pass through unchanged", async () => {
  expect(await normalizeCommand("npm install")).toBe("npm install")
  expect(await normalizeCommand("cat a.txt")).toBe("cat a.txt")
  expect(await normalizeCommand("ls -la")).toBe("ls -la")
})

test("git commands canonicalize (no longer identity)", async () => {
  expect(await normalizeCommand("git push")).toBe("git push")
  expect(await normalizeCommand("git -C /tmp/repo push")).toBe("git push")
  expect(await normalizeCommand("git commit -m \"x\"")).toBe("git commit -m \"x\"")
})

test("git without a subcommand passes through (fail closed)", async () => {
  expect(await normalizeCommand("git --version")).toBe("git --version")
  expect(await normalizeCommand("git -C /tmp/repo")).toBe("git -C /tmp/repo")
})
