#!/bin/bash
# ダブルクリックで Chanbara60 会場サーバーを起動します（Mac用）
cd "$(dirname "$0")"
if ! command -v node >/dev/null 2>&1; then
  echo "Node.js が見つかりません。https://nodejs.org/ から LTS 版をインストールしてから、もう一度ダブルクリックしてください。"
  read -n 1 -s -r -p "何かキーを押すと閉じます"; exit 1
fi
(sleep 1; open "http://localhost:8060/") &
node server/server.js
