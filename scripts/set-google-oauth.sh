#!/usr/bin/env bash
# Puts your own Google OAuth client on Auth0's google-oauth2 connection (replacing Auth0's dev keys).
# Usage: scripts/set-google-oauth.sh <path to the client JSON downloaded from Google Cloud Console>
# The secret is read from the file and sent to Auth0 only; it is never printed.
set -euo pipefail
FILE="${1:?usage: $0 <client_secret_....json>}"
CONN=$(auth0 api get "connections?strategy=google-oauth2" 2>/dev/null |
  python3 -c 'import sys,json;print(json.load(sys.stdin)[0]["id"])')
BODY=$(auth0 api get "connections/$CONN" 2>/dev/null | python3 -c '
import sys,json
conn=json.load(sys.stdin); g=json.load(open(sys.argv[1]))
g=g.get("web") or g.get("installed") or g
opts=conn.get("options",{})
opts.update({"client_id":g["client_id"],"client_secret":g["client_secret"]})
print(json.dumps({"options":opts}))' "$FILE")
auth0 api patch "connections/$CONN" --data "$BODY" 2>/dev/null |
  python3 -c 'import sys,json;o=json.load(sys.stdin)["options"];print("google-oauth2 client_id:",o.get("client_id"),"(Auth0 never returns the secret; a real Google sign-in confirms it)")'
