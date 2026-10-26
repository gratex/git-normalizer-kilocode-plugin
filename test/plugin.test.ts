/**
 * Generated/modified by AI Kilo Code 7.8.8-gratex-022, used model gti-litellm/mimo-2.6-flash
 *
 * Plugin-lane behaviour tests:
 * - the deny anchors match the CANONICAL form (so `git -C /tmp commit -m x` =>
 *   `git commit -m x` is caught by the plain `git commit` anchor the raw
 *   matcher misses)
 * - `tool.execute.before` throws on denied canonical forms (deny-only channel)
 * - every top-level command of a compound script is matched independently
 *   (`git add -A && git commit -m x` must expose the commit)
 * - fail-closed: direct git shapes the canonicalizer cannot canonicalize are
 *   denied when the toggle is on, innocent non-git commands always pass
 * - matcher is anchored prefix-token matching over canonical tokens
 * - agent override: a current agent whose merged ruleset explicitly `allow`s the
 *   command (resolved via the SDK client) skips the deny anchor; `ask`/`deny`/
 *   unknown agent/lookup failure fail closed, session rules come last
 */
import { test, expect } from "bun:test"
import { kiloGitRules, matchDeny, wildcardMatch } from "../src/index"
import { gitShape } from "../src/probe"

type HookOptions = { deny?: string[]; failClosed?: boolean; respectAgent?: boolean }

async function runHook(
  command: string,
  env: Record<string, string | undefined> = {},
  input: unknown = {},
  options?: HookOptions,
) {
  const saved: Record<string, string | undefined> = {}
  for (const [key, value] of Object.entries(env)) {
    saved[key] = process.env[key]
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  try {
    const hooks = await kiloGitRules(input as never, options)
    const before = hooks["tool.execute.before"]
    if (!before) throw new Error("tool.execute.before hook missing")
    const output: { args: Record<string, unknown> } = { args: { command } }
    await before({ tool: "bash", sessionID: "s", callID: "c" }, output)
    return { blocked: false, output }
  } catch (error) {
    return { blocked: true, message: error instanceof Error ? error.message : String(error) }
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  }
}

/** Minimal SDK-client double: `session.get` / `app.agents` with canned data. */
function fakeInput(
  session: Record<string, unknown> | (() => never),
  agents: unknown[] = [],
): { client: unknown } {
  return {
    client: {
      session: {
        get: async () => {
          if (typeof session === "function") session()
          return { data: session }
        },
      },
      app: { agents: async () => ({ data: agents }) },
    },
  }
}

/** A session whose current agent is `name` carrying the given ruleset. */
function agentSession(name: string | undefined, permission?: unknown) {
  const session = name === undefined ? { id: "s" } : { id: "s", agent: name }
  const agents = name === undefined || permission === undefined ? [] : [{ name, permission }]
  return { session, agents }
}

test("canonical anchors match every variant of the same git command", () => {
  const rules = ["git push"]
  expect(matchDeny("git push", rules)).toBe("git push")
  expect(matchDeny("git push -f", rules)).toBe("git push")
  expect(matchDeny("git push --force origin", rules)).toBe("git push")
  expect(matchDeny("git status", rules)).toBeUndefined()
  expect(matchDeny("git pushd", rules)).toBeUndefined()
  expect(matchDeny("git", rules)).toBeUndefined()
  expect(matchDeny("ls -la", rules)).toBeUndefined()
})

test("default deny anchors are git push and git commit; hook throws on canonicalized variants", async () => {
  expect((await runHook("ls -la")).blocked).toBe(false)
  expect((await runHook("git status")).blocked).toBe(false)
  expect((await runHook("git --version")).blocked).toBe(false)

  const push = await runHook("git push origin main")
  expect(push.blocked).toBe(true)
  expect(push.message).toContain("canonicalizes to 'git push'")

  expect((await runHook("git -C /tmp/repo push")).blocked).toBe(true)
  expect((await runHook("command git push")).blocked).toBe(true)
  expect((await runHook("sudo git push")).blocked).toBe(true)
  expect((await runHook("bash -c \"git push\"")).blocked).toBe(true)
  expect((await runHook("env git push")).blocked).toBe(true)

  const commit = await runHook("git commit -m hi")
  expect(commit.blocked).toBe(true)
  expect(commit.message).toContain("canonicalizes to 'git commit -m hi'")
  expect(commit.message).toContain("deny rule 'git commit'")

  expect((await runHook("git -C /tmp/repo commit -m hi")).blocked).toBe(true)
  expect((await runHook("git --color=always commit -m hi")).blocked).toBe(true)
  expect((await runHook("command git commit -m hi")).blocked).toBe(true)
  expect((await runHook("bash -c \"git commit -m hi\"")).blocked).toBe(true)
  expect((await runHook("env git commit -m hi")).blocked).toBe(true)
})

test("compound scripts expose every top-level command", async () => {
  expect((await runHook("git add -A && git commit -m hi")).blocked).toBe(true)
  expect((await runHook("cd /tmp/repo && git commit -m hi")).blocked).toBe(true)
  expect((await runHook("git add -A && git status")).blocked).toBe(false)
  expect((await runHook("git add -A && git push origin main")).blocked).toBe(true)
})

test("KILO_GIT_RULES_DENY extends the deny anchors", async () => {
  expect((await runHook("git status")).blocked).toBe(false)
  const reset = await runHook("git reset --hard HEAD", { KILO_GIT_RULES_DENY: "git reset" })
  expect(reset.blocked).toBe(true)
  expect(reset.message?.includes("deny rule 'git reset'")).toBe(true)
  // defaults stay active even when the env list is set
  expect((await runHook("git push", { KILO_GIT_RULES_DENY: "git reset" })).blocked).toBe(true)
  expect((await runHook("git commit -m hi", { KILO_GIT_RULES_DENY: "git reset" })).blocked).toBe(true)
})

test("fail-closed: uncanonicalizable direct git shape is denied", async () => {
  // the quoted subcommand is stranded as an `unresolved` token: no subcommand
  // field, no canonical form -> hidden-invocation bypass -> fail-closed deny
  const shape = await gitShape("git -C /tmp 'push' --force")
  expect(shape.direct).toBe(true)
  expect(shape.hasSubcommand).toBe(false)
  expect(shape.unresolved).toBeGreaterThan(0)
  expect((await runHook("git -C /tmp 'push' --force")).blocked).toBe(true)

  // known shapes must NOT be punished: no unresolved tokens, no subcommand needed
  expect((await runHook("git --version")).blocked).toBe(false)
  expect((await runHook("git -C /tmp/repo status")).blocked).toBe(false)
  const off = await runHook("git -C /tmp 'push' --force", { KILO_GIT_RULES_FAIL_CLOSED: "0" })
  expect(off.blocked).toBe(false)
})

test("fail-closed does not touch non-git or wrapped-unknown commands", async () => {
  expect((await runHook("npm install && cat package.json")).blocked).toBe(false)
  expect((await runHook("mywrapper git push")).blocked).toBe(false) // canonical passthrough + no direct git_command
})

test("non-bash tool calls are ignored entirely", async () => {
  const hooks = await kiloGitRules({} as never, undefined)
  await hooks["tool.execute.before"]!({ tool: "read", sessionID: "s", callID: "c" }, { args: { filePath: "/x" } })
  expect(true).toBe(true)
})

// ---------------------------------------------------------------------------
// Agent override — the CURRENT agent's config wins over the deny anchors
// ---------------------------------------------------------------------------

test("the current agent's explicit allow skips the deny anchors", async () => {
  // merged ruleset exactly as the server returns it: the agent's own `git *:
  // allow` lands LAST, so findLast picks it (gitagent's real shape)
  const gitagent = [
    { permission: "bash", pattern: "*", action: "ask" },
    { permission: "bash", pattern: "git *", action: "ask" },
    { permission: "bash", pattern: "git commit *", action: "deny" },
    { permission: "bash", pattern: "git push *", action: "deny" },
    { permission: "bash", pattern: "git *", action: "allow" },
  ]
  const { session, agents } = agentSession("gitagent", gitagent)
  const input = fakeInput(session, agents)

  expect((await runHook("git commit -m hi", {}, input)).blocked).toBe(false)
  expect((await runHook("git push origin main", {}, input)).blocked).toBe(false)
  // variants are freed too — the allow is evaluated on the canonical form
  expect((await runHook("git -C /tmp/repo push", {}, input)).blocked).toBe(false)
  expect((await runHook("command git commit -m hi", {}, input)).blocked).toBe(false)
  expect((await runHook("git add -A && git commit -m hi", {}, input)).blocked).toBe(false)
  // and the fail-closed lane is skipped for the same agent
  expect((await runHook("git -C /tmp 'push' --force", {}, input)).blocked).toBe(false)
})

test("without an explicit allow the deny anchors still apply", async () => {
  const code = [
    { permission: "bash", pattern: "*", action: "ask" },
    { permission: "bash", pattern: "git *", action: "ask" },
    { permission: "bash", pattern: "git commit *", action: "deny" },
    { permission: "bash", pattern: "git push *", action: "deny" },
  ]
  const withCode = agentSession("code", code)
  expect((await runHook("git commit -m hi", {}, fakeInput(withCode.session, withCode.agents))).blocked).toBe(true)
  expect((await runHook("git push", {}, fakeInput(withCode.session, withCode.agents))).blocked).toBe(true)

  // `ask` alone is NOT an override — only an explicit allow frees the anchor
  const askOnly = agentSession("asker", [{ permission: "bash", pattern: "git *", action: "ask" }])
  expect((await runHook("git push", {}, fakeInput(askOnly.session, askOnly.agents))).blocked).toBe(true)

  // no agent on the session, or an agent the server does not know -> fail closed
  const noAgent = agentSession(undefined, undefined)
  expect((await runHook("git push", {}, fakeInput(noAgent.session, noAgent.agents))).blocked).toBe(true)
  const unknownAgent = agentSession("ghost", undefined)
  expect((await runHook("git push", {}, fakeInput(unknownAgent.session, unknownAgent.agents))).blocked).toBe(true)
})

test("an allow written for the canonical form frees the wrapped variant", async () => {
  const { session, agents } = agentSession("gitagent", [
    { permission: "bash", pattern: "git commit *", action: "allow" },
  ])
  const input = fakeInput(session, agents)
  expect((await runHook("git -C /tmp/repo commit -m hi", {}, input)).blocked).toBe(false)
  expect((await runHook("git commit -m hi", {}, input)).blocked).toBe(false)
  // the same ruleset does not free push: no rule matches it
  expect((await runHook("git push", {}, input)).blocked).toBe(true)
})

test("the session ruleset is applied last, mirroring buildAskRuleset", async () => {
  const { session, agents } = agentSession("gitagent", [{ permission: "bash", pattern: "git *", action: "allow" }])
  // session rules come AFTER agent rules, so a session deny wins for findLast
  const sessionWithDeny = {
    ...session,
    permission: [{ permission: "bash", pattern: "git *", action: "deny" }],
  }
  expect((await runHook("git push", {}, fakeInput(sessionWithDeny, agents))).blocked).toBe(true)
  // ...while a session-less permission leaves the agent allow in charge
  expect((await runHook("git push", {}, fakeInput(session, agents))).blocked).toBe(false)
})

test("lookup failures fail closed: no client, thrown get, broken agents list", async () => {
  expect((await runHook("git push")).blocked).toBe(true) // no PluginInput client at all
  const throwing = fakeInput(() => {
    throw new Error("server unreachable")
  }, [])
  expect((await runHook("git push", {}, throwing)).blocked).toBe(true)
  const noPermission = fakeInput({ id: "s", agent: "gitagent" }, [{ name: "gitagent" }])
  expect((await runHook("git push", {}, noPermission)).blocked).toBe(true)
})

test("respectAgent toggle (env + option) restores unconditional deny", async () => {
  const { session, agents } = agentSession("gitagent", [
    { permission: "bash", pattern: "git *", action: "allow" },
  ])
  const input = fakeInput(session, agents)
  expect((await runHook("git push", {}, input)).blocked).toBe(false) // default: on
  expect((await runHook("git push", { KILO_GIT_RULES_RESPECT_AGENT: "0" }, input)).blocked).toBe(true)
  expect((await runHook("git push", { KILO_GIT_RULES_RESPECT_AGENT: "off" }, input)).blocked).toBe(true)
  expect((await runHook("git push", {}, input, { respectAgent: false })).blocked).toBe(true)
})

test("legacy map-shaped permission is honored and wildcard matching mirrors Kilo", async () => {
  const { session, agents } = agentSession("gitagent", { bash: { "git *": "allow" } })
  expect((await runHook("git push", {}, fakeInput(session, agents))).blocked).toBe(false)

  expect(wildcardMatch("git commit -m x", "git *")).toBe(true)
  expect(wildcardMatch("git", "git *")).toBe(true) // trailing " *" is optional
  expect(wildcardMatch("git push", "git commit *")).toBe(false)
  expect(wildcardMatch("bash", "*")).toBe(true)
})
