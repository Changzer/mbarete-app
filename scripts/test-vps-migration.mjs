import assert from "node:assert/strict";
import { mkdtemp, mkdir, writeFile, readFile, rm } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";

const commit = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
const backup = "backup-20261203-010203";

async function fixture() {
  const root = await mkdtemp(path.join(os.tmpdir(), "vps-migration-test-"));
  const bin = path.join(root, "bin");
  const app = path.join(root, "live-app~1");
  const backups = path.join(root, "backups", backup);
  await mkdir(bin, { recursive: true });
  await mkdir(path.join(app, ".git"), { recursive: true });
  await mkdir(backups, { recursive: true });
  await writeFile(path.join(app, "docker-compose.yml"), "services: {}\n");
  await writeFile(path.join(app, ".env"), "SECRET=mainland\n");
  await writeFile(path.join(backups, "manifest.json"), "{}\n");
  const log = path.join(root, "commands.log");
  const executables = {
    ssh: `#!/usr/bin/env bash
set -eu
printf 'ssh %s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  *"git rev-parse HEAD"*) printf '%s\\n' '${commit}' ;;
  *"git status --porcelain"*) printf '' ;;
  *"docker volume inspect"*) printf '%s\\n' "$LOCAL_BACKUP_DIR" ;;
  *"ls -1d"*) printf '%s\\n' '${backup}' ;;
  *) exit 0 ;;
esac
`,
    rsync: `#!/usr/bin/env bash
set -eu
printf 'rsync %s\\n' "$*" >> "$TEST_LOG"
dest="\${!#}"
case "$*" in
  *${backup}/*)
    mkdir -p "$dest"
    printf '{"version":2,"migrations":1,"tables":{},"fileRecords":{}}\\n' > "$dest/manifest.json"
    printf '' > "$dest/SHA256SUMS"
    ;;
  *"/app/"*)
    mkdir -p "$dest"
    printf 'services: {}\\n' > "$dest/docker-compose.yml"
    ;;
  *".env"*)
    printf 'SECRET=source\\n' > "$dest"
    ;;
esac
`,
    docker: `#!/usr/bin/env bash
set -eu
printf 'docker %s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  *"ps -q mbarete-app"*) printf 'fake-container\\n' ;;
  *"restore-backup.ts"*)
    if [[ "$*" == *"-p test-rehearsal"* || "$*" == *"$LOCAL_BACKUP_DIR"* ]]; then exit 0; fi
    exit "\${RESTORE_STATUS:-0}"
    ;;
  *) exit 0 ;;
esac
`,
    git: `#!/usr/bin/env bash
set -eu
printf 'git %s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  *"rev-parse HEAD"*) printf '%s\\n' '${commit}' ;;
  *"status --porcelain"*) printf '' ;;
  *) exit 0 ;;
esac
`,
    curl: "#!/usr/bin/env bash\nexit 0\n",
    sha256sum: "#!/usr/bin/env bash\nexit 0\n",
  };
  for (const [name, content] of Object.entries(executables)) {
    const target = path.join(bin, name);
    await writeFile(target, content, { mode: 0o755 });
  }
  const bashEnv = path.join(root, "stub-env.sh");
  const functions = Object.entries(executables).map(([name, script]) => {
    const body = script.split("\n").slice(1).join("\n").replaceAll("exit ", "return ");
    return `${name}() {\n${body}\n}\nexport -f ${name}\n`;
  }).join("\n");
  await writeFile(bashEnv, functions);
  return { root, bin, app, backups, log, bashEnv };
}

function envFor(f, overrides = {}) {
  const posix = (value) => value.replaceAll("\\", "/");
  return {
    ...process.env,
    PATH: `${posix(f.bin)}:${process.env.PATH}`,
    MIGRATION_HOOKS: posix(f.bashEnv),
    TEST_LOG: f.log,
    TOKYO_SSH: "mbarete@example.test",
    MAINLAND_APP_DIR: posix(f.app),
    TOKYO_APP_DIR: posix(f.app),
    MIGRATION_STAGE: posix(path.join(f.root, "stage")),
    LOCAL_BACKUP_DIR: posix(path.dirname(f.backups)),
    REHEARSE_PROJECT: "test-rehearsal",
    REHEARSE_PORT: "3100",
    ...overrides,
  };
}

async function run(f, overrides = {}) {
  return spawnSync("bash", ["scripts/migrate-vps.sh"], {
    cwd: process.cwd(),
    env: envFor(f, overrides),
    encoding: "utf8",
    maxBuffer: 5 * 1024 * 1024,
  });
}

const rehearsal = await fixture();
try {
  const result = await run(rehearsal);
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const log = await readFile(rehearsal.log, "utf8");
  assert.match(log, /backup-now\.ts/);
  assert.match(log, /rsync .*backup-20261203-010203/);
  assert.match(log, /docker compose -p test-rehearsal exec -T mbarete-app npx tsx scripts\/restore-backup\.ts \/tmp\/migration-restore/);
  assert.doesNotMatch(log, /reset --hard/);
  assert.doesNotMatch(log, /rsync -a mbarete@example\.test:.*\.env/);
  assert.match(await readFile(path.join(rehearsal.root, "stage", "app", ".env"), "utf8"), /SECRET=mainland/);
  console.log("VPS migration: rehearsal is isolated, verified and non-destructive by default");
} finally {
  await rm(rehearsal.root, { recursive: true, force: true });
}

const rollback = await fixture();
try {
  const result = await run(rollback, { CUTOVER: "1", RESTORE_STATUS: "1" });
  assert.equal(result.status, 1, "a failed live restore must abort cutover");
  const log = result.stdout + result.stderr + "\n" + await readFile(rollback.log, "utf8");
  assert.match(log, /creating a rollback backup of the live mainland app/);
  assert.match(log, /rolling back the mainland app to backup-20261203-010203/);
  assert.match(log, /live restore failed/);
  assert.ok(log.indexOf("creating a rollback backup of the live mainland app") < log.indexOf("reset --hard"), "rollback backup precedes code reset");
  assert.doesNotMatch(log, /stopping Tokyo/);
  console.log("VPS migration: failed live restore restores the prior code and backup");
} finally {
  await rm(rollback.root, { recursive: true, force: true });
}
