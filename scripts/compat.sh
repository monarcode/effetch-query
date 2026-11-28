#!/usr/bin/env bash
# Checks the packed package against a TypeScript version or a runtime that
# the smoke test doesn't use. It reuses the tarball and the consumer programs
# that `pnpm run smoke` writes to `.smoke`, so run that first.
#
#   bash scripts/compat.sh typescript 5.7   typecheck under NodeNext and Bundler
#   bash scripts/compat.sh runtime node     run the consumers with `node`
#   bash scripts/compat.sh runtime bun      … with `bun`
#   bash scripts/compat.sh runtime deno     … with `deno`
#
# A runtime runs the consumers compiled to JavaScript, so Node.js versions
# without type stripping can run them too. The runtime must be on PATH.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
mode="${1:-}"
target="${2:-}"
smoke="$root/.smoke"
source="$smoke/consumer"
consumers=(core.ts effetch.ts react.ts tanstack-router.ts)

if [ -z "$mode" ] || [ -z "$target" ]; then
	echo "Usage: bash scripts/compat.sh typescript <version> | runtime <node|bun|deno>" >&2
	exit 2
fi
tarballs=("$smoke"/monarcode-effetch-query-*.tgz)
if [ "${#tarballs[@]}" -ne 1 ] || [ ! -f "${tarballs[0]}" ]; then
	echo "✗ No smoke tarball in $smoke: run \`pnpm run smoke\` first" >&2
	exit 1
fi
for consumer in "${consumers[@]}"; do
	if [ ! -f "$source/$consumer" ]; then
		echo "✗ No $consumer in $source: run \`pnpm run smoke\` first" >&2
		exit 1
	fi
done
tarball="${tarballs[0]}"

cd "$root"
# The tarball must be packed from the current source.
newer="$(find src package.json -newer "$tarball" -print -quit)"
if [ -n "$newer" ]; then
	echo "✗ $newer changed after the smoke test packed $tarball: run \`pnpm run smoke\` again" >&2
	exit 1
fi
dev_version() {
	node -p "require('./package.json').devDependencies['$1']"
}
peers=(
	"effect@$(dev_version effect)"
	"@effect/atom-react@$(dev_version @effect/atom-react)"
	"@monarcode/effetch@$(dev_version @monarcode/effetch)"
	"@tanstack/react-router@$(dev_version @tanstack/react-router)"
	"react@$(dev_version react)"
	"react-dom@$(dev_version react-dom)"
	"scheduler@$(dev_version scheduler)"
	"@types/react@$(dev_version @types/react)"
	"@types/react-dom@$(dev_version @types/react-dom)"
	"@types/node@$(dev_version @types/node)"
)
typescript_version="$(dev_version typescript)"

# Outside the repository, so no tsconfig.json or node_modules of ours is in
# reach: the consumers see only what they install.
dir="$(mktemp -d "${TMPDIR:-/tmp}/effetch-query-compat.XXXXXX")"
trap 'rm -rf "$dir"' EXIT
for consumer in "${consumers[@]}"; do
	cp "$source/$consumer" "$dir/"
done
cd "$dir"
echo '{ "name": "effetch-query-compat-consumer", "private": true, "type": "module" }' >package.json

# One program per consumer, as the smoke test compiles them: each augments
# `Register` its own way.
tsconfig() {
	local resolution="$1"
	local file="$2"
	local module="NodeNext"
	if [ "$resolution" = Bundler ]; then
		module="ESNext"
	fi
	cat <<JSON
{
	"compilerOptions": {
		"target": "ES2022",
		"lib": ["ES2022", "DOM", "ESNext.Disposable"],
		"strict": true,
		"skipLibCheck": false,
		"module": "$module",
		"moduleResolution": "$resolution",
		"allowImportingTsExtensions": true,
		"noEmit": true
	},
	"files": ["$file"]
}
JSON
}

case "$mode" in
typescript)
	echo "› Installing the tarball (typescript@$target)"
	npm install --loglevel=error --no-audit --no-fund \
		"$tarball" "${peers[@]}" "typescript@$target" >/dev/null
	echo "› Typechecking with TypeScript $(./node_modules/.bin/tsc -v | sed 's/^Version //')"
	for consumer in "${consumers[@]}"; do
		for resolution in NodeNext Bundler; do
			tsconfig "$resolution" "$consumer" >"tsconfig.$resolution.json"
			echo "  $consumer ($resolution)"
			./node_modules/.bin/tsc -p "tsconfig.$resolution.json"
		done
	done
	;;
runtime)
	case "$target" in
	node | bun | deno) ;;
	*)
		echo "✗ Unknown runtime: $target (node, bun or deno)" >&2
		exit 2
		;;
	esac
	echo "› Installing the tarball"
	npm install --loglevel=error --no-audit --no-fund \
		"$tarball" "${peers[@]}" "typescript@$typescript_version" >/dev/null
	# Plain JavaScript, so the runtime's own TypeScript support isn't tested.
	for consumer in "${consumers[@]}"; do
		tsconfig NodeNext "$consumer" |
			sed 's/"allowImportingTsExtensions": true/"rewriteRelativeImportExtensions": true/; s/"noEmit": true/"outDir": "out"/' \
				>tsconfig.emit.json
		./node_modules/.bin/tsc -p tsconfig.emit.json
		program="out/${consumer%.ts}.js"
		case "$target" in
		node)
			echo "› Running $consumer with Node.js $(node --version)"
			node "$program"
			;;
		bun)
			echo "› Running $consumer with Bun $(bun --version)"
			bun "$program"
			;;
		deno)
			echo "› Running $consumer with $(deno --version | head -1)"
			# Reads the package and its dependencies from node_modules, and
			# React reads `NODE_ENV`.
			deno run --allow-read --allow-env=NODE_ENV "$program"
			;;
		esac
	done
	;;
*)
	echo "✗ Unknown mode: $mode (typescript or runtime)" >&2
	exit 2
	;;
esac

echo "✓ Compatibility check passed: $mode $target"
