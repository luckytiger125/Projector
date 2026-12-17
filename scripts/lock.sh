#!/bin/sh
# 重新生成依赖锁定文件（requirements.lock / requirements-sdk.lock）。
# 改了 requirements.txt 或 requirements-sdk.txt、或者想把依赖升到范围内的最新版时运行；生成后跑一遍测试再提交。
# 需要 uv：https://docs.astral.sh/uv/ （或 pip install uv）。
#
#   sh scripts/lock.sh            保留已锁的版本，只补上新增或改了范围的包
#   sh scripts/lock.sh --upgrade  全部升到范围内的最新版
#
# --universal：一份文件同时适用于 Windows（台式机）、macOS、Linux（CI）和 Python 3.10 以上各版本，
#   不同平台和版本该装什么由每行的条件决定。
# --generate-hashes：pip 会核对下载文件的哈希，和锁定时的不一样就拒绝安装。
set -e
cd "$(dirname "$0")/.."
UV="${UV:-uv}"
CC='sh scripts/lock.sh（见 README“依赖版本”）'
"$UV" pip compile requirements.txt --universal --python-version 3.10 --generate-hashes \
  --custom-compile-command "$CC" -o requirements.lock -q "$@"
# sdk 锁文件以 requirements.lock 为约束：两份文件里共有的包版本一致，装 sdk 不会改动主程序的依赖
"$UV" pip compile requirements.txt requirements-sdk.txt -c requirements.lock --universal --python-version 3.10 --generate-hashes \
  --custom-compile-command "$CC" -o requirements-sdk.lock -q "$@"
echo "已更新 requirements.lock、requirements-sdk.lock"
