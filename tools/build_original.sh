#!/bin/sh
# Compile the loops spektrafilm leaves to Numba into a WebAssembly module that
# Python (Pyodide) loads into its own memory. Needs clang and wasm-ld 18+.
set -e
cd "$(dirname "$0")/.."
o=$(mktemp -d)
clang --target=wasm32-unknown-unknown -O3 -msimd128 -mbulk-memory -fPIC -fvisibility=hidden -ffp-contract=off -fno-math-errno \
  -Wall -Werror -nostdlib -c engine/original/helpers.c -o "$o/helpers.o"
wasm-ld --experimental-pic -shared --unresolved-symbols=import-dynamic --strip-all "$o/helpers.o" -o web/original/helpers.so
rm -r "$o"
ls -l web/original/helpers.so
