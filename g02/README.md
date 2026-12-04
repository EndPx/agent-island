# Agent Island G02 local preflight

Run from `D:\Belajar\Hackacton\Hackacton yang masih jalan\Agentic Market`. G02 verifies the accepted G01 packages in `.local` and writes summaries under `.local/g02-evidence`. The final inputs, expected outputs, salts, and full private reports stay in the evaluator process. A sandbox receives only the exact registered source bytes and the current case input.

## Run on the prepared workspace

```powershell
wsl -d Ubuntu -u root -e bash -lc 'cd "/mnt/d/Belajar/Hackacton/Hackacton yang masih jalan/Agentic Market" && bash g02/linux-replay.sh'
```

Add `--limits-only` after the script name for a shorter probe run. A successful probe-only run reports `LIMITS_ONLY`. The full preflight returns `PASS_LOCAL` only when both clean runner scopes pass the probes and every report matches both the other runner and the corresponding G01 digest. A failure exits nonzero with `REVIEW_BLOCKED` and produces no success summary.

## WSL setup for another local workspace

Use Linux/amd64 with cgroup v2 and the `cpu`, `memory` and `pids` controllers available to the launcher. In Ubuntu, `bubblewrap`, `setpriv`, `prlimit`, Python 3 and `libseccomp.so.2` are required. The prepared workspace uses bubblewrap 0.11.1. Local root is limited to creating and delegating two fresh cgroups and cleaning up those cgroups. Both grading processes run as the unprivileged `G02_RUN_USER` (default `albary` here). No Docker daemon is involved.

Place the official `linux/amd64` image metadata, checked root filesystem and bubblewrap binary under `.local/g02-runtime` as shown below. `crane` pulls directly from the OCI registry. Download `crane` from its official release and verify its published checksums. The commands use the known workspace bubblewrap package layout.

```bash
cd '/mnt/d/Belajar/Hackacton/Hackacton yang masih jalan/Agentic Market'
mkdir -p .local/g02-runtime
cd .local/g02-runtime
apt-get download bubblewrap
dpkg-deb -x bubblewrap_*.deb bwrap
image='docker.io/library/node@sha256:d45d78e7929b46875bbd4e29bea672d5bc48186c6c3588306521c815e78352d6'
test "$(crane digest "$image" --platform linux/amd64)" = "${image#*@}"
crane manifest "$image" > oci-manifest.json
crane config "$image" --platform linux/amd64 > runtime-config.json
crane export "$image" --platform linux/amd64 node-rootfs.tar
mkdir node-rootfs
tar -xf node-rootfs.tar --directory node-rootfs --no-same-owner --no-same-permissions --exclude=dev
mkdir -p node-rootfs/dev
sha256sum node-rootfs/usr/local/bin/node
```

The expected Node binary SHA-256 is `41a74efb34cbde5c7632cdac0cf8bd1a14d0b8d73dc1e82755014d9a9ce70f5c`. Keep the extracted root and registry metadata in operator-controlled local storage. The evaluator verifies the exact OCI manifest, config digest and Node binary before each replay. Keep this workspace and its grading packages accessible only to trusted operators. [crane releases](https://github.com/google/go-containerregistry/releases) · [Bubblewrap isolation options](https://github.com/containers/bubblewrap/blob/main/bwrap.xml)

## Execution and evidence

- Each case starts a new read-only root, PID and network namespaces, and cgroup. The sandbox runs as UID/GID 65534 with an empty ambient environment, no effective capabilities and no new privileges. There are no host or project mounts. Seccomp denies socket creation and other host-facing syscalls. The OS profile probe confirms the restrictions.
- A self-contained ESM `solve(input)` runs with JavaScript built-ins and no module imports or Node host globals. The Node VM context shapes this ABI. The Linux namespaces, seccomp, and cgroup enforce the host boundary.
- `RLIMIT_CPU` delivers `SIGXCPU` at one second of process CPU and has a two-second hard fallback. A two-second wall watchdog kills the full case cgroup. Memory is capped at 256 MiB with zero swap and a 24-task maximum. The parent caps stdout at 524,288 bytes and checks source bytes before launching a case.
- The preflight tests a 65,536-byte source and rejects 65,537. It accepts exactly 524,288 output bytes and rejects 524,289. Busy CPU, idle timeout, and OOM are case failures. Missing or modified artifacts, missing pinned runtime, setup failures and replay divergence block review.
- Each clean runner has its own process, directory, and delegated cgroup on the same WSL host. Case sandboxes are fresh on every execution. The output contains only positions, ranking metrics, hashes, and probe evidence.

## Backend replay

The Windows API can enable authenticated uploads on loopback Anvil with `LOCAL_G02=1` and a disposable local attestor. The operator verdict command sends the latest canonical revisions and their checked raw uploads to `linux-replay.sh --registered` through the WSL bridge. Each runner verifies the same request digest and produces a canonical report independently. The backend publishes a leaderboard and produces evaluator signing data only after both reports match. The temporary registration snapshot stays under the ignored `.local/g02-requests` directory and is removed when the grading invocation finishes. Local run summaries stay under `.local/g02-evidence`. Public submissions and the Sepolia reviewer path remain disabled.
