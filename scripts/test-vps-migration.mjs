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
  await writeFile(path.join(root, "source-running"), "1\n");
  const log = path.join(root, "commands.log");
  const executables = {
    ssh: `#!/usr/bin/env bash
set -eu
printf 'ssh %s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  *"docker compose stop mbarete-app"*)
    printf '0\\n' > "$TEST_ROOT/source-running" ;;
  *"docker compose start mbarete-app"*)
    printf '1\\n' > "$TEST_ROOT/source-running" ;;
  *"docker compose exec -T mbarete-app npx tsx scripts/backup-now.ts"*)
    [ "$(cat "$TEST_ROOT/source-running")" = "1" ] || return 1 ;;
  *"docker compose run --rm -T mbarete-app npx tsx scripts/backup-now.ts"*)
    [ "$(cat "$TEST_ROOT/source-running")" = "0" ] || return 1 ;;
  *"git rev-parse HEAD"*) printf '%s\\n' '${commit}' ;;
  *"git status --porcelain"*) printf '' ;;
  *"docker compose ps --status running -q mbarete-app"*)
    if [ "$(cat "$TEST_ROOT/source-running")" = "1" ]; then printf 'source-container\\n'; fi ;;
  *"docker volume inspect"*) printf '%s\\n' "$LOCAL_BACKUP_DIR" ;;
  *"ls -1d"*) printf '%s\\n' '${backup}' ;;
  *) return 0 ;;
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
  *"cp "*"fake-container:"*)
    printf 'compose cp requires a service, not a container id\\n' >&2
    return 1 ;;
  *"restore-backup.ts"*)
    [[ "$*" == *" run --rm -T mbarete-app npx tsx "* ]] || return 1
    if [[ "$*" == *"-p test-rehearsal"* || "$*" == *"/app/backups/${backup}"* ]]; then return 0; fi
    return "\${RESTORE_STATUS:-0}" ;;
  *) return 0 ;;
esac
`,
    git: `#!/usr/bin/env bash
set -eu
printf 'git %s\\n' "$*" >> "$TEST_LOG"
case "$*" in
  *"rev-parse HEAD"*) printf '%s\\n' '${commit}' ;;
  *"status --porcelain"*) printf '' ;;
  *) return 0 ;;
esac
`,
    curl: `#!/usr/bin/env bash
printf 'curl %s\\n' "$*" >> "$TEST_LOG"
return 0
`,
    sha256sum: "#!/usr/bin/env bash\nreturn 0\n",
  };
  for (const [name, content] of Object.entries(executables)) {
    const target = path.join(bin, name);
    await writeFile(target, content, { mode: 0o755 });
  }
  const bashEnv = path.join(root, "stub-env.sh");
  const functions = Object.entries(executables).map(([name, script]) => {
    const body = script.split("\n").slice(1).join("\n");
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
    TEST_ROOT: posix(f.root),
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
  assert.match(log, /ssh .*docker compose stop mbarete-app/);
  assert.match(log, /ssh .*docker compose run --rm -T mbarete-app npx tsx scripts\/backup-now\.ts/);
  assert.doesNotMatch(log, /ssh .*docker compose exec -T mbarete-app npx tsx scripts\/backup-now\.ts/);
  assert.match(log, /docker compose -p test-rehearsal cp .* mbarete-app:\/tmp\/migration-restore/);
  assert.match(log, /docker compose -p test-rehearsal stop mbarete-app/);
  assert.match(log, /docker compose -p test-rehearsal run --rm -T mbarete-app npx tsx scripts\/restore-backup\.ts \/tmp\/migration-restore/);
  assert.match(log, /docker compose -p test-rehearsal start mbarete-app/);
  assert.match(log, /curl .*http:\/\/127\.0\.0\.1:3100\/api\/health/);
  assert.doesNotMatch(log, /cp .*fake-container:/);
  assert.doesNotMatch(log, /reset --hard/);
  assert.doesNotMatch(log, /rsync -a mbarete@example\.test:.*\.env/);
  assert.equal(await readFile(path.join(rehearsal.root, "source-running"), "utf8"), "1\n");
  assert.match(await readFile(path.join(rehearsal.root, "stage", "app", ".env"), "utf8"), /SECRET=mainland/);
  console.log("VPS migration: stopped-source backup and isolated one-off restore are valid");
} finally {
  await rm(rehearsal.root, { recursive: true, force: true });
}

const rollback = await fixture();
try {
  await writeFile(path.join(rollback.root, "source-running"), "0\n");
  const result = await run(rollback, {
    BACKUP_NAME: backup,
    CUTOVER: "1",
    RESTORE_STATUS: "1",
    LIVE_HEALTH_URL: "http://100.113.213.27:3000/api/health",
  });
  assert.equal(result.status, 1, "a failed live restore must abort cutover");
  const log = result.stdout + result.stderr + "\n" + await readFile(rollback.log, "utf8");
  assert.match(log, /creating a rollback backup of the live mainland app/);
  assert.match(log, /rolling back the mainland app to backup-20261203-010203/);
  assert.match(log, /live restore failed/);
  assert.match(log, /docker compose build mbarete-app/);
  assert.match(log, /docker compose run --rm -T mbarete-app npx tsx scripts\/restore-backup\.ts \/app\/backups\/backup-20261203-010203/);
  assert.doesNotMatch(log, /restore-backup\.ts .*vps-migration-test.*backups\/backup-20261203-010203/);
  assert.match(log, /curl .*http:\/\/100\.113\.213\.27:3000\/api\/health/);
  assert.ok(log.indexOf("creating a rollback backup of the live mainland app") < log.indexOf("reset --hard"), "rollback backup precedes code reset");
  assert.doesNotMatch(log, /stopping Tokyo/);
  console.log("VPS migration: failed live restore rebuilds and restores the prior installation");
} finally {
  await rm(rollback.root, { recursive: true, force: true });
}

const unfrozen = await fixture();
try {
  const result = await run(unfrozen, { CUTOVER: "1" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /CUTOVER=1 requires BACKUP_NAME/);
  assert.equal(await readFile(path.join(unfrozen.root, "source-running"), "utf8"), "1\n");
  assert.doesNotMatch(await readFile(unfrozen.log, "utf8"), /rsync|restore-backup/);
  console.log("VPS migration: live cutover refuses an unfrozen source snapshot");
} finally {
  await rm(unfrozen.root, { recursive: true, force: true });
}

const runningSource = await fixture();
try {
  const result = await run(runningSource, { BACKUP_NAME: backup, CUTOVER: "1" });
  assert.equal(result.status, 1);
  assert.match(result.stderr, /Tokyo's app must remain stopped/);
  assert.doesNotMatch(await readFile(runningSource.log, "utf8"), /rsync|restore-backup/);
  console.log("VPS migration: live cutover verifies that Tokyo is actually stopped");
} finally {
  await rm(runningSource.root, { recursive: true, force: true });
}

const frozen = await fixture();
try {
  await writeFile(path.join(frozen.root, "source-running"), "0\n");
  const result = await run(frozen, { BACKUP_NAME: backup });
  assert.equal(result.status, 0, result.stdout + result.stderr);
  const log = await readFile(frozen.log, "utf8");
  assert.doesNotMatch(log, /backup-now\.ts/);
  assert.doesNotMatch(log, /ssh .*docker compose start mbarete-app/);
  assert.equal(await readFile(path.join(frozen.root, "source-running"), "utf8"), "0\n");
  console.log("VPS migration: a frozen snapshot keeps the stopped source stopped");
} finally {
  await rm(frozen.root, { recursive: true, force: true });
}
