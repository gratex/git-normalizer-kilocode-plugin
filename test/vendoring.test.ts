// Generated/modified by AI Kilo Code 7.8.17-gratex-023, used model gti-litellm/deepseek-v4.1-flash
//
// Self-containment contract: Kilo clones a git plugin and loads it without
// installing npm dependencies, so every runtime import must resolve inside
// this repository. Also asserts that no .tgz artifact or npm dependency graph
// sneaks back in.
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import { fileURLToPath } from "node:url"
import path from "node:path"
import { test, expect } from "bun:test"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const pkg = JSON.parse(readFileSync(path.join(repo, "package.json"), "utf8"))

function files(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    if (entry === "node_modules" || entry === ".git") continue
    const full = path.join(dir, entry)
    if (statSync(full).isDirectory()) files(full, out)
    else out.push(full)
  }
  return out
}

test("runtime dependency files are vendored", () => {
  for (const file of [
    "vendor/web-tree-sitter/tree-sitter.js",
    "vendor/web-tree-sitter/tree-sitter.wasm",
    "vendor/tree-sitter-bash/tree-sitter-bash.wasm",
  ]) {
    expect(existsSync(path.join(repo, file))).toBe(true)
  }
})

test("src imports the vendored runtime, never the npm package names", () => {
  const normalize = readFileSync(path.join(repo, "src", "normalize.ts"), "utf8")
  expect(normalize).toContain('from "../vendor/web-tree-sitter/tree-sitter.js"')
  expect(normalize).toContain('from "../vendor/web-tree-sitter/tree-sitter.wasm"')
  expect(normalize).toContain('from "../vendor/tree-sitter-bash/tree-sitter-bash.wasm"')
  expect(normalize).not.toMatch(/^import\s+[^;]*from\s+"(?:web-tree-sitter|tree-sitter-bash)"/m)
})

test("the package declares a server entrypoint and no runtime dependencies", () => {
  expect(pkg.exports["./server"]).toBe("./src/index.ts")
  expect(pkg.dependencies).toBeUndefined()
})

test("the repository ships no .tgz artifacts", () => {
  const found = files(repo).filter((file) => file.endsWith(".tgz"))
  expect(found).toStrictEqual([])
})
