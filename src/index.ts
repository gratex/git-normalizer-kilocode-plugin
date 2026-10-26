/**
 * Generated/modified by AI Kilo Code 7.8.8-gratex-022, used model gti-litellm/mimo-2.6-flash
 *
 * kilo-git-rules — hook-only Kilo Code plugin enforcing git deny rules over the
 * canonical bash command form.
 *
 * Delivery lane: point 1 of the git-command-canonicalization plan (deny-only)
 * and point 2 (vendored dependencies) — the plugin brings its own
 * web-tree-sitter runtime and the git-extended tree-sitter-bash grammar, both
 * installed from pinned .tgz tarballs by scripts/install.sh (never from the npm
 * registry at install time). The canonicalization algorithm itself is consumed
 * verbatim from the canonical bundle (`git-normalizer`), so it keeps a single
 * source of truth.
 *
 * Hook surface (see the plan):
 * - `tool.execute.before` — deny-only. Runs before the tool's own permission
 *   ask and has no channel to allow or demote a call, so this plugin can only
 *   throw to abort. It sees the RAW bash command string and canonicalizes it
 *   itself with the git-extended grammar.
 * - `permission.ask` is intentionally NOT used here: it is declared in the
 *   plugin contract but only partially wired for trigger coverage, so no part
 *   of this plugin may rely on it.
 * - `@kilocode/plugin` appears ONLY as `import type` — the import is erased
 *   when the plugin module is loaded, so the installed plugin needs the SDK in
 *   its dependency graph nowhere (Kilo additionally adds the SDK itself at
 *   boot for file:// plugins).
 *
 * Fail-closed: a direct git invocation the canonicalizer cannot canonicalize
 * (stranded unresolved tokens before any recognizable subcommand, e.g. a
 * quoted `'push'`) is denied when fail-closed is enabled. Non-git commands and
 * recognized-but-not-denied git commands pass through; `bash -c "git push"`,
 * `sudo git push` etc. unfold first and are denied on their canonical form.
 *
 * Deny rules: `KILO_GIT_RULES_DENY` environment variable (comma-separated
 * anchors like `git push`, `git commit --amend`), matched as leading token
 * sequences against the canonical form's tokens (typically `git <subcommand>
 * [<flags>]`, positional args dropped). Plugin options from the config
 * `plugin` array (`[spec, { deny: [...] }]`) extend the list. The built-in
 * defaults are `git push` and `git commit`; each top-level command of a
 * compound script is canonicalized independently, so `git add -A && git commit`
 * exposes the commit for matching.
 *
 * Agent override — local/global config is superseded by the CURRENT agent in
 * use: before a deny hit (or a fail-closed hit) is thrown, the plugin resolves
 * the session's agent over the SDK client (`client.session.get` →
 * `Session.Info.agent`, set for subagent child sessions too) and that agent's
 * merged permission ruleset (`client.app.agents` → `Agent.Info.permission`:
 * defaults → global/local `kilo.jsonc` → per-agent config, i.e. the same
 * ruleset `askPermission` evaluates, with the agent's own rules last). The
 * winning `bash` rule is picked with Kilo's semantics (`findLast` over
 * wildcard-matching rules) on BOTH the canonical and the raw form; when it is
 * an explicit `allow` (e.g. gitagent's `bash: { "git *": allow }`), the deny
 * anchor is skipped and Kilo's normal permission lane decides instead. `ask`,
 * `deny`, an unknown agent or any lookup failure keep the throw — fail closed.
 * Toggle: option `{ respectAgent: false }` / `KILO_GIT_RULES_RESPECT_AGENT=0`.
 */

import type { Hooks, PluginInput, PluginModule, PluginOptions } from "@kilocode/plugin"
import { canonicalizeCommands } from "./normalize"
import { gitShape } from "./probe"

/**
 * Built-in deny anchors; KILO_GIT_RULES_DENY / plugin options only extend these.
 * Mirrors the standard permission stack, where both publish and history-writing
 * commits are reserved for the dedicated git agent.
 */
export const DEFAULT_DENY = ["git push", "git commit"]

/** Leading-token-anchor deny matcher over the canonical form's tokens. */
export function matchDeny(canonical: string, patterns: readonly string[]): string | undefined {
  const target = canonical.trim().split(/\s+/)
  return patterns.find((pattern) => {
    const anchor = pattern.trim().split(/\s+/)
    if (anchor.length === 0 || anchor.length > target.length) return false
    return anchor.every((token, i) => token === target[i])
  })
}

/** Deny anchors from the environment: KILO_GIT_RULES_DENY="git push, git commit". */
function envDenyList(): string[] {
  const raw = process.env.KILO_GIT_RULES_DENY ?? ""
  return raw
    .split(",")
    .map((item) => item.trim())
    .filter((item) => item.startsWith("git"))
}

function denyList(options: { deny?: string[] } | undefined): string[] {
  const custom = [...envDenyList(), ...(options?.deny ?? []).map((item) => item.trim()).filter(Boolean)]
  // the built-in default anchors always stay active; env/options only extend them
  return [...DEFAULT_DENY, ...custom]
}

function failClosed(options: { failClosed?: boolean } | undefined): boolean {
  if (options?.failClosed !== undefined) return Boolean(options.failClosed)
  const env = process.env.KILO_GIT_RULES_FAIL_CLOSED
  if (env === undefined) return true
  return !["0", "false", "no", "off"].includes(env.trim().toLowerCase())
}

function respectAgent(options: { respectAgent?: boolean } | undefined): boolean {
  if (options?.respectAgent !== undefined) return Boolean(options.respectAgent)
  const env = process.env.KILO_GIT_RULES_RESPECT_AGENT
  if (env === undefined) return true
  return !["0", "false", "no", "off"].includes(env.trim().toLowerCase())
}

/** One permission rule as the server returns it (validated loosely). */
type PermissionRule = { permission?: unknown; pattern?: unknown; action?: unknown }

/**
 * Kilo's wildcard matcher, ported from `packages/opencode/src/util/wildcard.ts`
 * so rule evaluation here behaves exactly like `Permission.evaluate`: `*` / `?`
 * globs, and a trailing `" *"` makes the tail optional (`git *` matches `git`).
 */
export function wildcardMatch(str: string, pattern: string): boolean {
  if (str) str = str.replaceAll("\\", "/")
  if (pattern) pattern = pattern.replaceAll("\\", "/")
  let escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, "\\$&") // escape special regex chars
    .replace(/\*/g, ".*") // * becomes .*
    .replace(/\?/g, ".") // ? becomes .
  if (escaped.endsWith(" .*")) {
    escaped = escaped.slice(0, -3) + "( .*)?" // trailing " *" is optional
  }
  const flags = process.platform === "win32" ? "si" : "s"
  return new RegExp("^" + escaped + "$", flags).test(str)
}

/**
 * Rules out of an `Agent.Info.permission` / `Session.Info.permission` value.
 * The live server returns the merged ruleset (array); the legacy config-shaped
 * map (`{ bash: { "git *": "allow" } }`) is tolerated for older/newer shapes —
 * anything unrecognized yields no rules, i.e. no allow (fail closed).
 */
function rulesOf(permission: unknown): PermissionRule[] {
  if (Array.isArray(permission)) {
    return permission.filter((item): item is PermissionRule => Boolean(item) && typeof item === "object")
  }
  if (permission && typeof permission === "object") {
    const bash = (permission as Record<string, unknown>).bash
    if (bash && typeof bash === "object" && !Array.isArray(bash)) {
      return Object.entries(bash as Record<string, string>).map(([pattern, action]) => ({
        permission: "bash",
        pattern,
        action,
      }))
    }
  }
  return []
}

/** Winning `bash` rule for one command form: `findLast`, mirroring `Permission.evaluate`. */
function winningBashRule(rules: readonly PermissionRule[], command: string): PermissionRule | undefined {
  return rules.findLast(
    (rule) =>
      typeof rule.permission === "string" &&
      typeof rule.pattern === "string" &&
      wildcardMatch("bash", rule.permission) &&
      wildcardMatch(command, rule.pattern),
  )
}

/**
 * Does the CURRENT agent of the session explicitly `allow` this command?
 * Resolved over the SDK client: `client.session.get` gives the session's agent
 * and session ruleset, `client.app.agents` the agents' merged rulesets. The
 * agent ruleset is placed first and the session ruleset last, matching
 * `KiloSessionPrompt.buildAskRuleset` (later rules win for non-guarded agents).
 * Evaluated for both the canonical and the raw command, so agent rules written
 * against either form are honored. Any failure returns `false` — fail closed.
 */
export async function agentAllows(
  input: PluginInput | undefined,
  sessionID: string,
  canonical: string,
  raw: string,
): Promise<boolean> {
  const client = input?.client as unknown as
    | {
        session?: { get?: (options: Record<string, unknown>) => Promise<{ data?: unknown }> | { data?: unknown } }
        app?: { agents?: (options?: Record<string, unknown>) => Promise<{ data?: unknown }> | { data?: unknown } }
      }
    | undefined
  if (!sessionID || !client?.session?.get || !client?.app?.agents) return false
  try {
    const sessionRes = await client.session.get({ path: { id: sessionID } })
    const session = sessionRes?.data as { agent?: unknown; permission?: unknown } | undefined
    const agentName = typeof session?.agent === "string" ? session.agent : ""
    if (!agentName) return false

    const agentsRes = await client.app.agents()
    const agents = agentsRes?.data as Array<{ name?: unknown; permission?: unknown }> | undefined
    const agent = Array.isArray(agents) ? agents.find((item) => item?.name === agentName) : undefined

    const rules = [...rulesOf(agent?.permission), ...rulesOf(session?.permission)]
    if (winningBashRule(rules, canonical)?.action === "allow") return true
    if (raw !== canonical && winningBashRule(rules, raw)?.action === "allow") return true
    return false
  } catch {
    return false // fail closed: a broken lookup never widens the deny lane
  }
}

export const kiloGitRules = async (input: PluginInput, options?: PluginOptions): Promise<Hooks> => {
  const opts = options as { deny?: string[]; failClosed?: boolean; respectAgent?: boolean } | undefined
  const deny = denyList(opts)
  const failAll = failClosed(opts)
  const allowByAgent = respectAgent(opts)

  const hooks: Hooks = {
    "tool.execute.before": async (hookInput, output) => {
      const command = typeof output?.args?.command === "string" ? output.args.command : ""
      if (!command.trim()) return

      const sessionID = typeof hookInput?.sessionID === "string" ? hookInput.sessionID : ""
      const canonicals = await canonicalizeCommands(command)
      for (const canonical of canonicals) {
        const hit = matchDeny(canonical, deny)
        if (hit) {
          // config of the CURRENT agent wins: an explicit allow skips the anchor
          if (allowByAgent && (await agentAllows(input, sessionID, canonical, command))) continue
          throw new Error(
            `Blocked by kilo-git-rules: bash command canonicalizes to '${canonical}', which matches deny rule '${hit}'`,
          )
        }
      }

      if (!failAll) return
      const shape = await gitShape(command)
      if (shape.direct && !shape.hasSubcommand && shape.unresolved > 0) {
        if (allowByAgent && (await agentAllows(input, sessionID, command, command))) return
        throw new Error(
          `Blocked by kilo-git-rules (fail-closed): the bash command contains a direct git invocation that could not be canonicalized (unrecognized tokens before any subcommand)`,
        )
      }
    },
  }
  return hooks
}

/** Module shape required by the plugin contract: id + async server() returning Hooks. */
const KiloGitRules: PluginModule = {
  id: "kilo-git-rules",
  server: kiloGitRules,
}

export default KiloGitRules
