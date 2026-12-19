import { readFile, writeFile } from "node:fs/promises";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { build } from "esbuild";
import globals from "esbuild-plugin-globals";
import swc from "@swc/core";

const root = fileURLToPath(new URL("../", import.meta.url));
const { version } = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
const revision = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8", windowsHide: true }).trim();
const metro = ["react", "react-native", "util", "moment", "chroma-js", "lodash", "react-native-webview"];
const output = "dist/moggcord-mobile.js";
await build({
  absWorkingDir: root, entryPoints: ["runtime/bootstrap.ts"], outfile: output,
  tsconfig: "runtime/tsconfig.json", bundle: true, format: "iife", target: "es2020",
  supported: { "const-and-let": false }, minify: true, charset: "ascii",
  loader: { ".jpg": "dataurl", ".png": "dataurl", ".html": "text" },
  // Discord's Hermes has globalThis but no Node-style global, which the AAC decoder reads: it crashed with "Property
  // 'global' doesn't exist" when a video's sound was converted
  define: { window: "globalThis", global: "globalThis", __DEV__: "false", __MOGGCORD_TEST__: "false",
    __BUILDS_BRANCH__: '"main"', MOGGCORD_MOBILE_VERSION: JSON.stringify(version),
    // Kept out of the source: release builds get it from an Actions secret
    __DEEPL_KEY__: JSON.stringify(process.env.MOGGCORD_DEEPL_KEY ?? ""),
    __GROQ_KEY__: JSON.stringify(process.env.MOGGCORD_GROQ_KEY ?? "") },
  inject: ["runtime/shims/asyncIteratorSymbol.js", "runtime/shims/promiseAllSettled.js"],
  alias: {
    "!bunny-deps-shim!": path.join(root, "runtime/shims/depsModule.ts"),
    spitroast: path.join(root, "runtime/vendor/spitroast/index.mjs"),
    "react/jsx-runtime": path.join(root, "runtime/shims/jsxRuntime.ts"),
    fs: path.join(root, "runtime/shims/emptyModule.ts"),
    path: path.join(root, "runtime/shims/emptyModule.ts")
  },
  logLimit: 8,
  plugins: [
    {
      name: "hermes-transforms",
      setup(builder) {
        builder.onLoad({ filter: /\.[cm]?[jt]sx?$/, namespace: "file" }, async args => {
          const ts = /\.tsx?$/.test(args.path);
          const result = await swc.transformFile(args.path, {
            jsc: {
              parser: { syntax: ts ? "typescript" : "ecmascript", tsx: args.path.endsWith(".tsx") },
              externalHelpers: true,
              transform: { react: { runtime: "automatic" } }
            },
            env: {
              targets: "fully supports es6",
              include: ["transform-block-scoping", "transform-classes", "transform-async-to-generator", "transform-async-generator-functions"],
              exclude: ["transform-parameters", "transform-template-literals", "transform-exponentiation-operator",
                "transform-named-capturing-groups-regex", "transform-nullish-coalescing-operator", "transform-object-rest-spread",
                "transform-optional-chaining", "transform-logical-assignment-operators"]
            }
          });
          // Hermes's TextDecoder refuses labels it doesn't know, like "utf8" or "utf-16le", which opusscript asks for
          // as it loads: it crashed with "Failed to construct 'TextDecoder'" before a voice message was converted.
          // Without a decoder it decodes those strings itself, so a label Hermes refuses now just leaves none
          const code = args.path.includes("node_modules")
            ? result.code.replace(/new TextDecoder\((["'][^"']+["'])\)/g, "(function(){try{return new TextDecoder($1)}catch(e){}})()")
            : result.code;
          return { contents: code, loader: "js" };
        });
      }
    },
    globals(Object.fromEntries(metro.map(name => [name, 'require("!bunny-deps-shim!")[' + JSON.stringify(name) + "]"]))),
    {
      name: "moggcord-build-info",
      setup(builder) {
        builder.onResolve({ filter: /^bunny-build-info$/ }, () => ({ path: "info", namespace: "build-info" }));
        builder.onLoad({ filter: /.*/, namespace: "build-info" }, () => ({
          contents: "export var version=" + JSON.stringify(version) + ", hash=" + JSON.stringify(revision) + ', branch="moggcord";',
          loader: "js"
        }));
      }
    }
  ],
  banner: { js: "/* Moggcord Mobile. Framework and plugin notices are in runtime/LICENSE and NOTICE.md. */" }
});
const bundlePath = new URL("../" + output, import.meta.url);
// esbuild's ASCII output leaves Unicode in regular-expression literals.
// Escape those code units so the installed Android updater can verify the file byte-for-byte.
const source = await readFile(bundlePath, "utf8");
const ascii = source.replace(/[^\x00-\x7f]/g, character => "\\u" + character.charCodeAt(0).toString(16).padStart(4, "0"));
if (ascii !== source) await writeFile(bundlePath, ascii);
const size = Buffer.byteLength(ascii);
if (!size || size > 8 * 1024 * 1024) throw new Error("Unexpected mobile bundle size");
console.log(output + " · " + size + " bytes");
