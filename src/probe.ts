/**
 * Generated/modified by AI Kilo Code 7.8.8-gratex-022, used model gti-litellm/glm-5.3-flash
 *
 * gitShape — fail-closed shape probe over the RAW bash command string.
 *
 * Parses the command with the same git-extended bash grammar the canonicalizer
 * uses (the git_command node carries a queryable `subcommand` field; tokens the
 * grammar cannot classify before the subcommand are exposed under the
 * `unresolved` field). This module never decides anything on its own — it only
 * reports shapes so the plugin can implement the plan's fail-closed rule:
 *
 *   deny (throw) on any direct git invocation shape it cannot canonicalize.
 *
 * "Direct" means the grammar saw a `git_command` node — bare `git`, a path
 * ending in `git`/`git.exe`, or escaped forms. Wrappers (sudo/command/env/...)
 * produce generic `command` nodes and stay out of scope: the canonicalizer
 * peels its known wrappers and re-parses, unknown wrappers pass through
 * unchanged (documented bundle limitation).
 */

import type { Node } from "web-tree-sitter"
import { bashParser } from "./normalize"

export type GitShape = {
  /** true when at least one git_command node appears in the parsed tree */
  direct: boolean
  /** true when every git_command node carries a recognizable subcommand */
  hasSubcommand: boolean
  /** total count of `unresolved` tokens across all git_command nodes */
  unresolved: number
}

function walk(node: Node, visit: (node: Node) => void): void {
  visit(node)
  for (const child of node.namedChildren) {
    if (child) walk(child, visit)
  }
}

function countUnresolved(node: Node): number {
  let count = 0
  for (let i = 0; i < node.children.length; i++) {
    if (node.fieldNameForChild(i) === "unresolved") count++
  }
  return count
}

/** Parse the raw command and report the git shapes the grammar saw. */
export async function gitShape(command: string): Promise<GitShape> {
  const parser = await bashParser()
  const tree = parser.parse(command)
  let direct = false
  let allHaveSubcommand = true
  let unresolved = 0
  if (!tree) return { direct, hasSubcommand: allHaveSubcommand, unresolved }

  walk(tree.rootNode, (node) => {
    if (node.type !== "git_command") return
    direct = true
    allHaveSubcommand = allHaveSubcommand && Boolean(node.childForFieldName("subcommand"))
    unresolved += countUnresolved(node)
  })

  return { direct, hasSubcommand: allHaveSubcommand, unresolved }
}
