import assert from "node:assert/strict"
import { describe, it } from "node:test"
import type { ToolBeforeEvent } from "../src/events.js"
import { createGitPushGuardTool, extractGitRemoteHost } from "../src/tools/git-push-guard.js"

function shellEvent(command: string, cwd = "/home/dev/workspace"): ToolBeforeEvent {
  return {
    kind: "tool.before",
    ide: "antigravity",
    sessionId: "sess-1",
    tool: "run_command",
    command,
    cwd,
  }
}

describe("git-push-guard", () => {
  it("extracts hostnames from SCP, SSH, and HTTPS git remotes without tripping on Windows drive paths", () => {
    assert.equal(extractGitRemoteHost("git@example.com:team/app.git"), "example.com")
    assert.equal(extractGitRemoteHost("https://example.com/team/app.git"), "example.com")
    assert.equal(extractGitRemoteHost("ssh://git@example.com:2222/team/app.git"), "example.com")
    assert.equal(extractGitRemoteHost("C:\\Users\\dev\\repo"), undefined)
    assert.equal(extractGitRemoteHost("origin"), undefined)
  })

  it("refuses direct git push matching remote host across POSIX, PowerShell Set-Location, -C, and wsl wrappers", () => {
    const remotes = new Map<string, string>([
      ["/mnt/c/Users/dev/git/acme-service::origin", "git@example.invalid:org/acme-service.git"],
      ["/home/dev/personal-repo::origin", "https://example.org/dev/personal-repo.git"],
    ])
    const tool = createGitPushGuardTool({
      id: "acme-push-guard",
      matchRemoteHosts: ["example.invalid"],
      matchRepoPrefixes: ["C:\\Users\\dev\\git\\acme-", "C:\\Users\\dev\\git\\app_"],
      resolveRemoteUrl: (repoDir, remote) => remotes.get(`${repoDir}::${remote}`),
      platform: "linux",
      refusalMessage: (m) => `REFUSED push for ${m.repoDir} (${m.remoteHost ?? "prefix"})`,
    })

    for (const cmd of [
      "Set-Location 'C:\\Users\\dev\\git\\acme-service'; git add pom.xml && git push origin feat-1",
      "git -C /mnt/c/Users/dev/git/acme-service push origin feat-1",
      "wsl -d Ubuntu -- bash -c 'cd /mnt/c/Users/dev/git/acme-service && git push'",
      "git push git@example.invalid:org/other.git HEAD:refs/heads/feat-2",
      "Set-Location 'C:\\Users\\dev\\git\\acme-unconfigured'; git.exe push",
      "Set-Location 'C:\\Users\\dev\\git\\app_legacy'; git push origin feat-3",
    ]) {
      const actions = tool.handle(shellEvent(cmd)) as readonly { kind: string; reason?: string }[]
      assert.equal(actions.length, 1, `expected refusal for: ${cmd}`)
      assert.equal(actions[0]!.kind, "refuse")
      assert.match(actions[0]!.reason ?? "", /REFUSED push/)
    }
  })

  it("allows pushes to non-matching remotes and non-push git commands in guarded repos", () => {
    const remotes = new Map<string, string>([
      ["/mnt/c/Users/dev/git/acme-service::origin", "git@example.invalid:org/acme-service.git"],
      ["/home/dev/personal-repo::origin", "https://example.org/dev/personal-repo.git"],
    ])
    const tool = createGitPushGuardTool({
      matchRemoteHosts: ["example.invalid"],
      matchRepoPrefixes: ["/mnt/c/Users/dev/git/acme-"],
      resolveRemoteUrl: (repoDir, remote) => remotes.get(`${repoDir}::${remote}`),
      platform: "linux",
      refusalMessage: "blocked",
    })

    for (const [cmd, cwd] of [
      ["git push origin main", "/home/dev/personal-repo"],
      ["Set-Location 'C:\\Users\\dev\\git\\acme-service'; git status && git commit -m 'msg'", "/home/dev/workspace"],
      ["git -C /mnt/c/Users/dev/git/acme-service ls-remote --heads origin", "/home/dev/workspace"],
      ["echo 'do not run git push directly'", "/mnt/c/Users/dev/git/acme-service"],
    ] as const) {
      const actions = tool.handle(shellEvent(cmd, cwd))
      assert.deepEqual(actions, [], `expected allow for: ${cmd}`)
    }
  })
})
