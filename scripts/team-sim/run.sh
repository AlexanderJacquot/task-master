#!/usr/bin/env bash
# Simulates a team on one machine (ADR 033, ADR 048): a local sync server with TM_TEAM=on,
# an admin (Alice) and a member (Bob), and three desktop apps with their own identifiers, so
# each has its own config and database and none touches the installed app's. The third app,
# Carol, is on no team but has a server of her own (ADR 055): invite her from Alice's
# Settings → Team and paste the link in hers, and she syncs with both.
#
#   scripts/team-sim/run.sh server   build and start the team server (foreground, Ctrl-C stops)
#   scripts/team-sim/run.sh own      the same for Carol's own server, in another terminal
#   scripts/team-sim/run.sh apps     build the debug app bundles, each signed in to its server
#   scripts/team-sim/run.sh open     start the apps (their logs go to $TEAM_SIM_DIR)
#   scripts/team-sim/run.sh status   each member's /info and how many ops each space holds, and
#                                    how many Carol's own server holds
#   scripts/team-sim/run.sh cli …    the server's CLI on the sim data (e.g. cli user remove Bob)
#   scripts/team-sim/run.sh reset    delete the server's data and the apps' config and data
#
# Run `server` and `own` in a terminal each, then `apps` and `open` in another. Environment:
#   TEAM_SIM_DIR   server data, tokens and built apps (default: target/team-sim)
#   TEAM_SIM_PORT  the team server's port (default: 8787); Carol's own is the next one
#   TEAM_SIM_ID    prefix of the apps' identifiers, so of their config and data folders
#                  (default: space.solarnexus.taskmaster.teamsim)
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
DIR="${TEAM_SIM_DIR:-$ROOT/target/team-sim}"
PORT="${TEAM_SIM_PORT:-8787}"
URL="http://127.0.0.1:$PORT"
OWN_PORT="$((PORT + 1))"
OWN_URL="http://127.0.0.1:$OWN_PORT"
MEMBERS=(Alice Bob)
# Has an app and a server of her own, but no user on the team's until an invite makes one.
GUESTS=(Carol)
ID="${TEAM_SIM_ID:-space.solarnexus.taskmaster.teamsim}"
SERVER="$ROOT/target/debug/task-master-server"

export TM_LISTEN="127.0.0.1:$PORT"
export TM_DATA_DIR="$DIR/server"
export TM_AUTH=token
export TM_TEAM=on
export TM_TEAM_NAME="${TM_TEAM_NAME:-Sim Team}"
# The pages of share links and invites.
export TM_WEB_DIR="$ROOT/apps/desktop/dist-guest"

lower() { tr '[:upper:]' '[:lower:]' <<<"$1"; }
identifier() { echo "$ID.$(lower "$1")"; }
product() { echo "Task Master $1"; }
# The first member runs the team.
role_of() { [[ "$1" == "${MEMBERS[0]}" ]] && echo admin || echo member; }

config_dir() {
  case "$(uname)" in
    Darwin) echo "$HOME/Library/Application Support/$(identifier "$1")" ;;
    *) echo "${XDG_CONFIG_HOME:-$HOME/.config}/$(identifier "$1")" ;;
  esac
}

data_dir() {
  case "$(uname)" in
    Darwin) config_dir "$1" ;;
    *) echo "${XDG_DATA_HOME:-$HOME/.local/share}/$(identifier "$1")" ;;
  esac
}

build_pages() {
  command -v pnpm >/dev/null || return 0
  install_packages
  (cd "$ROOT" && pnpm --silent --filter desktop build:guest >/dev/null)
}

install_packages() {
  [[ -d "$ROOT/node_modules" ]] || (cd "$ROOT" && pnpm install --frozen-lockfile)
}

build_server() {
  # Outside the dev shell (no cargo) the binary built earlier will do.
  if ! command -v cargo >/dev/null && [[ -x "$SERVER" ]]; then
    return
  fi
  cargo build --manifest-path "$ROOT/Cargo.toml" -p taskmaster-server --quiet
}

# One user and one sync token per member, made once; the tokens are kept in $DIR.
ensure_members() {
  mkdir -p "$DIR/tokens"
  local name users
  users="$("$SERVER" user list)"
  for name in "${MEMBERS[@]}"; do
    if ! grep -qw "$name" <<<"$users"; then
      "$SERVER" user add "$name" --role "$(role_of "$name")" >/dev/null
    fi
    local file="$DIR/tokens/$(lower "$name")"
    if [[ ! -s "$file" ]]; then
      "$SERVER" token add "$(lower "$name")-sim" --user "$name" --scope sync | head -n1 >"$file"
      chmod 600 "$file"
    fi
  done
}

# The server's CLI on the data of Carol's own server, which runs no team.
own_server() {
  TM_LISTEN="127.0.0.1:$OWN_PORT" TM_DATA_DIR="$DIR/own" TM_TEAM=off "$SERVER" "$@"
}

ensure_guests() {
  mkdir -p "$DIR/tokens"
  local name file
  for name in "${GUESTS[@]}"; do
    file="$DIR/tokens/$(lower "$name")"
    if [[ ! -s "$file" ]]; then
      own_server token add "$(lower "$name")-sim" --scope sync | head -n1 >"$file"
      chmod 600 "$file"
    fi
  done
}

token_of() {
  local file="$DIR/tokens/$(lower "$1")"
  [[ -s "$file" ]] || { echo "no token for $1: run '$0 server' and '$0 own' first" >&2; exit 1; }
  cat "$file"
}

# The app's config.json, signed in to a server ($2) and joined (what the first sync's
# "keep this device's data" choice saves), so the app syncs from its first start. One account,
# as versions before two connections wrote it: a member's goes to the team's too (ADR 055).
write_config() {
  local name="$1" url="$2" dir
  dir="$(config_dir "$name")"
  mkdir -p "$dir"
  if [[ -f "$dir/config.json" ]]; then
    echo "$(product "$name"): keeping $dir/config.json"
    return
  fi
  local token
  token="$(token_of "$name")"
  cat >"$dir/config.json" <<EOF
{
  "sync": {
    "url": "$url",
    "token": "$token",
    "device_name": "$(lower "$name")-sim",
    "joined": true
  }
}
EOF
  chmod 600 "$dir/config.json"
  echo "$(product "$name"): wrote $dir/config.json"
}

write_configs() {
  local name
  for name in "${MEMBERS[@]}"; do write_config "$name" "$URL"; done
  for name in "${GUESTS[@]}"; do write_config "$name" "$OWN_URL"; done
}

bundle_path() {
  local name="$1" base="$DIR/apps/$(lower "$1")"
  case "$(uname)" in
    Darwin) echo "$base/$(product "$name").app" ;;
    *) echo "$base/taskmaster-desktop" ;;
  esac
}

build_app() {
  local name="$1" out
  out="$DIR/apps/$(lower "$name")"
  local overrides
  # Its own identifier, so its own config and database; skips `tsc`, which CI runs.
  overrides=$(cat <<EOF
{
  "identifier": "$(identifier "$name")",
  "productName": "$(product "$name")",
  "build": { "beforeBuildCommand": "pnpm exec vite build" }
}
EOF
)
  echo "Building $(product "$name")…"
  (
    cd "$ROOT/apps/desktop"
    case "$(uname)" in
      Darwin) pnpm tauri build --debug --bundles app --config "$overrides" ;;
      *) pnpm tauri build --debug --no-bundle --config "$overrides" ;;
    esac
  )
  rm -rf "$out"
  mkdir -p "$out"
  case "$(uname)" in
    Darwin) cp -R "$ROOT/target/debug/bundle/macos/$(product "$name").app" "$out/" ;;
    *) cp "$ROOT/target/debug/taskmaster-desktop" "$out/" ;;
  esac
  echo "$(product "$name"): $(bundle_path "$name")"
}

cmd_server() {
  build_server
  build_pages
  ensure_members
  echo "Team server '$TM_TEAM_NAME' on $URL, data in $TM_DATA_DIR"
  echo "Members: ${MEMBERS[*]} (tokens in $DIR/tokens)"
  exec "$SERVER" serve
}

cmd_own() {
  build_server
  ensure_guests
  echo "${GUESTS[*]}'s own server on $OWN_URL, data in $DIR/own"
  own_server serve
}

cmd_apps() {
  install_packages
  local name
  write_configs
  for name in "${MEMBERS[@]}" "${GUESTS[@]}"; do build_app "$name"; done
}

cmd_open() {
  local name path
  write_configs
  for name in "${MEMBERS[@]}" "${GUESTS[@]}"; do
    path="$(bundle_path "$name")"
    [[ -e "$path" ]] || { echo "missing $path: run '$0 apps' first" >&2; exit 1; }
    # The binary itself: `open -n` on a freshly built ad-hoc bundle can return without
    # starting it.
    [[ "$(uname)" == Darwin ]] && path="$path/Contents/MacOS/taskmaster-desktop"
    nohup "$path" >"$DIR/$(lower "$name").log" 2>&1 &
    echo "$(product "$name") started (log: $DIR/$(lower "$name").log)"
  done
}

cmd_status() {
  curl -fsS "$URL/health" >/dev/null || { echo "server not running on $URL" >&2; exit 1; }
  local name token
  for name in "${MEMBERS[@]}"; do
    token="$(token_of "$name")"
    echo "== $name"
    curl -fsS -H "Authorization: Bearer $token" "$URL/info"
    echo
    echo "personal ops: $(head_of "$token" "")   team ops: $(head_of "$token" /team)"
  done
  if curl -fsS "$OWN_URL/health" >/dev/null 2>&1; then
    for name in "${GUESTS[@]}"; do
      echo "== $name's own server"
      echo "ops: $(URL="$OWN_URL" head_of "$(token_of "$name")" "")"
    done
  fi
}

# The newest op's sequence number in a space ("" or "/team"): how many ops it holds.
head_of() {
  curl -fsS -H "Authorization: Bearer $1" "$URL$2/sync/pull?after=0&limit=1" \
    | sed -E 's/.*"head":([0-9-]+).*/\1/'
}

cmd_reset() {
  local name
  if curl -fsS "$URL/health" >/dev/null 2>&1 || curl -fsS "$OWN_URL/health" >/dev/null 2>&1; then
    echo "stop the servers first" >&2
    exit 1
  fi
  rm -rf "$DIR/server" "$DIR/own" "$DIR/tokens"
  for name in "${MEMBERS[@]}" "${GUESTS[@]}"; do
    rm -rf "$(config_dir "$name")" "$(data_dir "$name")"
  done
  echo "reset: server data, tokens and the apps' config and data deleted"
}

case "${1:-}" in
  server) cmd_server ;;
  own) cmd_own ;;
  apps) cmd_apps ;;
  open) cmd_open ;;
  status) cmd_status ;;
  cli)
    shift
    exec "$SERVER" "$@"
    ;;
  reset) cmd_reset ;;
  *)
    sed -n '2,21p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
