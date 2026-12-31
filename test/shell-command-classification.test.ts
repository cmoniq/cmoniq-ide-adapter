import assert from "node:assert/strict"
import { test } from "node:test"
import {
  classifyCommand,
  classifyShellCommand,
  commandWrites,
  shellCommandWrites,
  type ShellCommandClass,
} from "../src/index.js"

function assertClass(commands: readonly string[], expected: ShellCommandClass): void {
  for (const command of commands) {
    const actual = classifyShellCommand(command)
    assert.equal(actual, expected, `expected ${expected} for: ${command}`)
    assert.equal(shellCommandWrites(command), expected !== "read", `shellCommandWrites mismatch for: ${command}`)
  }
}

test("3-class classifier recognizes proven read-only commands inside and outside the Dec 23–29 sample", () => {
  assertClass(
    [
      // Process, system, hardware, and filesystem inspection (sample + unseen commands)
      "pstree -ap 1234 || ps -ef | awk '{print $1, $2}'",
      "pgrep -af 'opencode run' | cut -c1-120",
      "pidof node",
      "lsof -i :8080",
      "lsblk -f",
      "lscpu",
      "findmnt -D",
      "mountpoint -q /",
      "lsmod | grep overlay",
      "lsattr README.md",
      "getfacl README.md",
      "readelf -h /bin/ls",
      "strings /bin/ls | head -n 5",
      "hexdump -C package.json | head -n 4",
      "zcat access.log.gz | grep 500 | wc -l",
      "zgrep -c ERROR app.log.gz",
      "zipinfo archive.zip",
      "diffstat changes.patch",
      "dpkg-query -W bash",
      "apt-cache policy bash",
      "whois example.com",
      "traceroute example.com",
      "timedatectl status",
      "hostnamectl status",
      "loginctl list-sessions",
      // Read-only GitHub CLI (`gh`)
      "gh pr list --state open --json number,title",
      "gh pr view 42 --comments",
      "gh pr diff 42",
      "gh pr checks 42",
      "gh -R owner/repo pr list --limit 10",
      "gh issue list -l bug",
      "gh issue view 17",
      "gh repo view owner/repo --json name,defaultBranchRef",
      "gh run list --limit 5",
      "gh run list -w ci.yml",
      "gh run view 999 --log",
      "gh workflow list",
      "gh release list",
      "gh search prs --author @me",
      "gh auth status",
      "gh api repos/owner/repo/pulls --jq '.[].number'",
      "gh api -X GET repos/owner/repo/issues -f state=open",
      // Read-only Docker / Podman / Kubernetes / Helm
      "docker ps -a",
      "docker images --format '{{.Repository}}:{{.Tag}}'",
      "docker logs --tail 50 api",
      "docker inspect api",
      "docker stats --no-stream",
      "docker -H ssh://prod ps",
      "docker container ls",
      "docker image ls",
      "docker volume ls",
      "docker network ls",
      "docker system df",
      "docker compose -f compose.yml ps",
      "docker compose logs --tail 20 web",
      "docker compose config",
      "podman ps -a",
      "podman pod ls",
      "kubectl get pods -n prod",
      "kubectl -n prod logs deploy/api --tail 50",
      "kubectl describe pod web-1",
      "kubectl config current-context",
      "kubectl auth can-i get pods",
      "helm list -A",
      "helm template ./chart",
      "helm repo list",
      // Read-only Cmoniq CLIs (`quotapus`, `squirrelevant`, `ide-adapter`)
      "quotapus limits --history --limit 5 --json",
      "quotapus limits --summary --subscription openai --json",
      "quotapus advise --json",
      "quotapus check --config /etc/quotapus/config.json",
      "quotapus doctor --json",
      "quotapus unreserved list --json",
      "quotapus telemetry status --json",
      "quotapus sync-activity --dry-run --json",
      "quotapus sync-quota --dry-run --json",
      "quotapus feedback --dry-run --rating 5 --category ux --summary ok",
      "squirrelevant recall abc123 --json",
      "squirrelevant check --json",
      "squirrelevant doctor --json",
      "squirrelevant telemetry preview --json",
      "ide-adapter settings status --json",
      "ide-adapter quota status --json",
      "ide-adapter quota ingest --ide claude-code --format statusline --print-status",
      "ide-adapter quota ingest --ide claude-code --format stream-json --stdout",
      // Archive, YAML, package, toolchain, and version probes outside the sample
      "tar -tf archive.tar.gz",
      "tar tf archive.tar",
      "tar --list -f archive.tar",
      "unzip -l archive.zip",
      "unzip -t archive.zip",
      "yq '.version' config.yaml",
      "apt list --installed",
      "brew info node",
      "brew services list",
      "pip list --format=json",
      "pip3 show pytest",
      "uv pip list",
      "uv python list",
      "uv tool list",
      "cargo version",
      "go version",
      "go env GOPATH",
      "go doc fmt.Println",
      "go mod graph",
      "curl --version",
      "git fsck",
      "git verify-commit HEAD",
      "wsl --list",
      "wsl --status",
      "ls > /dev/null 2>&1",
      "timeout 10 docker ps -a | grep api",
    ],
    "read",
  )
})

test("3-class classifier recognizes known mutations, redirections, in-place flags, and mutating subcommands", () => {
  assertClass(
    [
      // Direct mutations & file redirections (even on read or opaque commands)
      "rm -rf /tmp/x",
      "touch marker.txt",
      "echo hi > out.txt",
      "echo hi >> out.txt",
      "ls > out.txt",
      "python3 inspect.py > out.txt",
      "unknown-tool > out.txt",
      "unknown-tool --help > out.txt",
      // Edge-case in-place & output flags
      "sed -i 's/a/b/' file.txt",
      "sed -i.bak 's/a/b/' file.txt",
      "sed -Ei 's/a/b/' file.txt",
      "sed -ni '1,5p' file.txt",
      "sed --in-place 's/a/b/' file.txt",
      "awk -i inplace '{ print }' file.txt",
      "awk '{ print $1 > \"out.txt\" }' file.txt",
      "awk -o out.awk '{ print }' file.txt",
      "awk 'BEGIN { system(\"touch x\") }'",
      "yq -i '.a = 1' config.yaml",
      "yq --inplace '.a = 1' config.yaml",
      "sort -o sorted.txt names.txt",
      "find . -delete",
      "find . -fprint list.txt",
      // Mutating `gh` invocations (including implicit POST via `-f`/`-F`/`--input` and `--web`)
      "gh api repos/owner/repo/issues -f title=bug",
      "gh api repos/owner/repo/issues -F body=@note.md",
      "gh api repos/owner/repo/issues --input payload.json",
      "gh api -X POST repos/owner/repo/issues",
      "gh api --method=DELETE repos/owner/repo/releases/1",
      "gh pr create --title x",
      "gh pr merge 42",
      "gh pr checkout 42",
      "gh pr view 42 --web",
      "gh pr view 42 -w",
      "gh run download 999",
      "gh release download v1.0.0",
      "gh repo clone owner/repo",
      // Mutating Docker / Podman / Kubernetes / Helm
      "docker run --rm alpine echo hi",
      "docker rm -f api",
      "docker stop api",
      "docker exec -it api sh",
      "docker compose up -d",
      "docker compose down",
      "docker compose config -o resolved.yml",
      "podman rm api",
      "kubectl apply -f deploy.yaml",
      "kubectl delete pod web-1",
      "kubectl exec -it web-1 -- sh",
      "kubectl config use-context prod",
      "helm template --output-dir out ./chart",
      "helm install rel ./chart",
      "helm repo add stable https://example.com",
      // Mutating Cmoniq CLIs
      "quotapus advise dismiss --subscription openai",
      "quotapus unreserved add --start 2026-12-30T20:00:00Z",
      "quotapus sync-activity --machine dev",
      "quotapus sync-quota install",
      "quotapus serve",
      "quotapus update",
      "quotapus telemetry enable",
      "quotapus feedback --send --rating 5 --category ux --summary ok",
      "squirrelevant serve",
      "squirrelevant update",
      "squirrelevant uninstall",
      "squirrelevant telemetry disable",
      // Mutating archive, network, package, systemd, git, and WSL commands
      "tar -xf archive.tar.gz",
      "tar -czf out.tar.gz src",
      "tar --extract -f archive.tar",
      "unzip archive.zip",
      "unzip -l archive.zip -d /tmp",
      "curl -o page.html https://example.com",
      "curl -O https://example.com/a.tgz",
      "curl -X POST https://example.com/api",
      "curl -d '{\"a\":1}' https://example.com/api",
      "apt install jq",
      "dpkg -i pkg.deb",
      "brew install ripgrep",
      "npm ci",
      "npm install lodash",
      "pip install requests",
      "uv add ruff",
      "cargo build",
      "go build ./...",
      "go env -w GOPROXY=direct",
      "systemctl restart taskybara",
      "journalctl --vacuum-time=2d",
      "timedatectl set-timezone UTC",
      "git commit -m 'msg'",
      "git branch -D old",
      "git worktree add ../wt",
      "wsl --shutdown",
      "wsl bash -ic 'rm -rf /tmp/x'",
    ],
    "write",
  )
})

test("3-class classifier keeps opaque interpreters, unknown binaries, and unparseable commands uncertain", () => {
  assertClass(
    [
      // Opaque interpreters & shells (never silently read, even with `--version` or script `--help`)
      "python3 script.py",
      "python3 -c 'print(1)'",
      "python3 script.py --help",
      "node -e 'console.log(1)'",
      "node --version",
      "node scripts/check.mjs",
      "bun run check.ts",
      "deno eval 'console.log(1)'",
      "bash script.sh",
      "bash -c 'echo hi'",
      "sh -c 'ls'",
      "ruby -e 'puts 1'",
      "perl -e 'print 1'",
      "eval 'echo hi'",
      "source ./env.sh",
      // Unknown binaries (never silently assumed read)
      "unknown-program",
      "my-custom-cli status",
      "/usr/local/bin/unlisted-probe --json",
      // Unknown subcommands & opaque flags on known CLIs
      "git my-custom-alias",
      "docker bogus-subcommand",
      "gh custom-ext run",
      "quotapus bogus",
      "squirrelevant bogus",
      "kubectl custom-plugin",
      "helm plugin-cmd",
      "rattorney unknown-group",
      "wotter bogus",
      "systemctl unknown-verb",
      "openssl unknown-subcmd",
      "npm run build",
      "npm ls -g --depth=0",
      "cargo test",
      "go test ./...",
      "uv run pytest",
      "sed -f script.sed input.txt",
      "awk -f script.awk input.txt",
      "find . -exec my-tool {} +",
      "tar -tf archive.tar --to-command=sh",
      // Remote / network probes & WSL opaque forms
      "curl -s https://example.com/health",
      "curl -K curl.cfg https://example.com",
      "ssh board 'docker ps'",
      "wsl",
      'wsl bash -ic "git log $REV"',
      "wsl bash -ic 'python3 app.py'",
      // Unparseable shell text & opaque git program hooks
      'echo "unclosed',
      "echo $(ps",
      "echo >",
      "git -c core.fsmonitor=myhook status",
      "git --config-env=core.fsmonitor=FSM status",
      "GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0=myhook git status",
    ],
    "uncertain",
  )
})

test("3-class composition follows read < uncertain < write across pipes, substitutions, wrappers, and exemptions", () => {
  // read + read -> read
  assert.equal(classifyShellCommand("pstree -p && docker ps | grep api"), "read")
  assert.equal(classifyShellCommand("echo $(quotapus limits --json)"), "read")
  assert.equal(classifyCommand('env -S "pstree -p"'), "read")
  assert.equal(commandWrites('env -S "pstree -p"'), false)

  // read + uncertain -> uncertain
  assert.equal(classifyShellCommand("ls && python3 inspect.py"), "uncertain")
  assert.equal(classifyShellCommand("echo $(unknown-tool)"), "uncertain")
  assert.equal(classifyShellCommand("cat <<E\n$(unknown-tool)\nE"), "uncertain")
  assert.equal(classifyShellCommand("timeout 10 python3 app.py"), "uncertain")
  assert.equal(classifyShellCommand('env -S "unknown-program"'), "uncertain")

  // uncertain + write -> write (known mutation dominates uncertain)
  assert.equal(classifyShellCommand("python3 inspect.py && rm -rf /tmp/x"), "write")
  assert.equal(classifyShellCommand("echo $(unknown-tool) && rm x"), "write")
  assert.equal(classifyShellCommand("echo $(rm x) && unknown-tool"), "write")
  assert.equal(classifyShellCommand("cat <<E\n$(rm x)\nE"), "write")
  assert.equal(classifyShellCommand('git -c core.fsmonitor="rm x" status'), "write")
  assert.equal(classifyShellCommand('GIT_CONFIG_KEY_0=core.fsmonitor GIT_CONFIG_VALUE_0="rm x" git status'), "write")
  assert.equal(classifyShellCommand("wsl bash -ic 'python3 app.py && rm x'"), "write")
  assert.equal(classifyShellCommand('env -S "rm x"'), "write")

  // Exemption callback preserves 3-class semantics on inner substitutions
  const isOwn = (commands: readonly string[]) => commands.length > 0 && commands.every((c) => c.startsWith("own-tool save"))
  assert.equal(classifyShellCommand('own-tool save "$(cat x)"', isOwn), "read")
  assert.equal(classifyShellCommand('own-tool save "$(unknown-tool)"', isOwn), "uncertain")
  assert.equal(classifyShellCommand('own-tool save "$(rm x)"', isOwn), "write")
})
