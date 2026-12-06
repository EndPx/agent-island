#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname -- "$(realpath -- "$0")")/.."
root=$PWD
user=${G02_RUN_USER:-albary}
uid=$(id -u "$user")
gid=$(id -g "$user")
[[ $EUID == 0 && $uid != 0 ]] || { printf '%s\n' 'Use WSL root for cgroup delegation and name an unprivileged G02_RUN_USER'; exit 1; }
runtime="$root/.local/g02-runtime"
node="$runtime/node-rootfs/usr/local/bin/node"
as_user=(/usr/bin/setpriv "--reuid=$uid" "--regid=$gid" --init-groups)
evidence="$root/.local/g02-evidence"
"${as_user[@]}" mkdir -p "$evidence"

mode=replay
grader_root="$root/.local"
request=
case "${1:-}" in
  '') [[ $# == 0 ]] || exit 2 ;;
  --limits-only) [[ $# == 1 ]] || exit 2; mode=limits ;;
  --registered)
    [[ $# == 3 ]] || exit 2
    umask 077
    exec 9>/run/lock/agent-island-g02-grading.lock
    /usr/bin/flock -n 9 || { printf '%s\n' 'Grading host busy. Retry after the current replay.' >&2; exit 75; }
    mode=registered
    request=$2
    grader_root=$3
    ;;
  *) exit 2 ;;
esac
result=$("${as_user[@]}" mktemp -d "$evidence/$mode-XXXXXX")
cgroup=
cleanup() {
  if [[ -n $cgroup && $cgroup == /sys/fs/cgroup/agent-island-g02-* && -d $cgroup ]]; then
    printf '1\n' > "$cgroup/cgroup.kill"
    rmdir "$cgroup/supervisor" "$cgroup" 2>/dev/null || true
  fi
}
trap cleanup EXIT

run_one() {
  local name=$1
  local runner="$result/$name"
  local scope="agent-island-g02-$name-$(cat /proc/sys/kernel/random/uuid)"
  cgroup="/sys/fs/cgroup/$scope"
  "${as_user[@]}" mkdir "$runner"
  mkdir "$cgroup"
  chown "$uid:$gid" "$cgroup" "$cgroup/cgroup.procs" "$cgroup/cgroup.threads" "$cgroup/cgroup.subtree_control"
  (
    printf '%s\n' "$BASHPID" > "$cgroup/cgroup.procs"
    cd "$runner"
    args=(--runner "$runner")
    if [[ $mode == limits ]]; then args+=(--limits-only); fi
    if [[ $mode == registered ]]; then args+=(--registered "$request"); fi
    exec "${as_user[@]}" env -i PATH=/usr/bin:/bin G02_SCOPE="$scope" G02_RUNTIME_ROOT="$runtime" \
      G02_GRADER_ROOT="$grader_root" G02_HOST_CANARY=synthetic "$node" "$root/g02/replay.mjs" "${args[@]}"
  )
  cleanup
  cgroup=
}
run_one runner-a
if [[ $mode != limits ]]; then run_one runner-b; fi
"${as_user[@]}" "$node" "$root/g02/replay.mjs" --compare "$result" "$mode"
