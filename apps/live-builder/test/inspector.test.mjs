/* The oh-inspector Vite plugin that the live-builder skill tells the agent to
   copy into a project. These tests run it in a real Vite dev server and a
   real production build of test/fixture, a small React + TypeScript app. */

import assert from "node:assert/strict";
import { dirname, join } from "node:path";
import { after, before, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { build, createServer, transformWithOxc } from "vite";
import ohInspector from "../../../skills/live-builder/oh-inspector.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, "fixture");
const config = (extra = {}) => ({
  root,
  cacheDir: join(here, "..", "node_modules", ".vite-fixture"),
  configFile: false,
  logLevel: "silent",
  plugins: [react(), ohInspector()],
  ...extra,
});

const TAGGED_RUNTIME = "\0oh-inspector:jsx-dev-runtime";
const dataUrl = (code) => `data:text/javascript,${encodeURIComponent(code)}`;

/* Compiles TSX the way @vitejs/plugin-react 6 does on the dev server (Oxc,
   development JSX) and runs it against the plugin's runtime and real React. */
async function renderWithInspector(source, { root: projectRoot, file, importSource = "react", runtimeUrl }) {
  const plugin = ohInspector();
  plugin.configResolved({ root: projectRoot });
  const specifier = `${importSource}/jsx-dev-runtime`;
  const id = plugin.resolveId(specifier, file);
  assert.ok(id, `${specifier} is wrapped`);
  const runtime = plugin
    .load(id)
    .replace(JSON.stringify(specifier), JSON.stringify(runtimeUrl ?? import.meta.resolve("react/jsx-dev-runtime")));
  const { code } = await transformWithOxc(source, file, {
    lang: "tsx",
    jsx: { runtime: "automatic", development: true, importSource },
  });
  assert.ok(code.includes(JSON.stringify(specifier)), code);
  const { App } = await import(dataUrl(code.replace(JSON.stringify(specifier), JSON.stringify(dataUrl(runtime)))));
  return renderToStaticMarkup(createElement(App));
}

describe("oh-inspector tagging", () => {
  const source = [
    "function Card(props: { title: string }) {",
    "  return <h2 data-props={Object.keys(props).join(\",\")}>{props.title}</h2>;",
    "}",
    "",
    "export function App() {",
    "  const label: string = \"pill\";",
    "  return (",
    "    <>",
    "      <main id=\"top\">",
    "        <Card title={label} />",
    "        <p className=\"note\">",
    "          {label}",
    "        </p>",
    "      </main>",
    "    </>",
    "  );",
    "}",
  ].join("\n");

  it("tags DOM elements with their root-relative file and line, not components or fragments", async () => {
    const html = await renderWithInspector(source, { root: "/work/app", file: "/work/app/src/App.tsx" });
    assert.equal(
      html,
      '<main id="top" data-oh-source="src/App.tsx:9">' +
        '<h2 data-props="title" data-oh-source="src/App.tsx:2">pill</h2>' +
        '<p class="note" data-oh-source="src/App.tsx:11">pill</p>' +
        "</main>",
    );
  });

  it("makes paths relative to a Windows root", async () => {
    const html = await renderWithInspector(source, { root: "C:\\work\\app", file: "C:/work/app/src/App.tsx" });
    assert.match(html, /<main id="top" data-oh-source="src\/App.tsx:9">/);
  });

  it("keeps the absolute path of a file outside the root", async () => {
    const html = await renderWithInspector(source, { root: "/work/app", file: "/work/shared/App.tsx" });
    assert.match(html, /<main id="top" data-oh-source="\/work\/shared\/App.tsx:9">/);
  });

  it("wraps a custom JSX import source (Emotion, MUI) and still calls its runtime", async () => {
    // Stands in for @emotion/react/jsx-dev-runtime: React's runtime plus a mark.
    const custom = `import { Fragment, jsxDEV as reactJsxDEV } from ${JSON.stringify(import.meta.resolve("react/jsx-dev-runtime"))};
export { Fragment };
export function jsxDEV(type, props, ...rest) {
  return reactJsxDEV(type, typeof type === "string" ? { ...props, "data-custom": "" } : props, ...rest);
}`;
    const html = await renderWithInspector(source, {
      root: "/work/app",
      file: "/work/app/src/App.tsx",
      importSource: "@emotion/react",
      runtimeUrl: dataUrl(custom),
    });
    assert.match(html, /<main id="top" data-oh-source="src\/App.tsx:9" data-custom="">/);
    assert.match(html, /<p class="note" data-oh-source="src\/App.tsx:11" data-custom="">/);
  });
});

describe("oh-inspector on the dev server", () => {
  let server;
  before(async () => {
    server = await createServer(config({ server: { middlewareMode: true, ws: false } }));
  });
  after(() => server.close());

  it("routes the app's JSX through the tagging runtime, rooted at the project", async () => {
    const { code } = await server.transformRequest("/src/App.tsx");
    assert.match(code, /from "\/@id\/__x00__oh-inspector:jsx-dev-runtime"/);
    const runtime = await server.transformRequest(TAGGED_RUNTIME);
    assert.ok(runtime.code.includes(JSON.stringify(`${root}/`)), "the runtime strips the project root");
  });

  it("leaves non-JSX modules alone", async () => {
    const { code } = await server.transformRequest("/src/greeting.ts");
    assert.doesNotMatch(code, /oh-inspector|jsx-dev-runtime/);
  });

  it("injects the picker into the served page", async () => {
    const html = await server.transformIndexHtml("/", '<html><body><div id="root"></div></body></html>');
    assert.match(html, /<script type="module">\(function picker\(\)/);
    assert.match(html, /oh-inspector:pick/);
  });
});

describe("oh-inspector under Vitest (serve, mode test)", () => {
  let server;
  before(async () => {
    server = await createServer(config({ mode: "test", server: { middlewareMode: true, ws: false } }));
  });
  after(() => server.close());

  it("leaves the app's JSX and the page alone", async () => {
    const { code } = await server.transformRequest("/src/App.tsx");
    assert.doesNotMatch(code, /oh-inspector/);
    const html = await server.transformIndexHtml("/", '<html><body><div id="root"></div></body></html>');
    assert.doesNotMatch(html, /oh-inspector/);
  });
});

describe("oh-inspector plugin hooks", () => {
  const plugin = ohInspector();

  it("applies to the dev server only, not to builds or tests", () => {
    assert.equal(plugin.apply({}, { command: "serve", mode: "development" }), true);
    assert.equal(plugin.apply({}, { command: "serve", mode: "test" }), false);
    assert.equal(plugin.apply({}, { command: "build", mode: "production" }), false);
  });

  it("wraps the dev JSX runtime for app sources only", () => {
    assert.equal(plugin.resolveId("react/jsx-dev-runtime", "/app/src/App.tsx"), "\0oh-inspector:jsx-dev-runtime");
    assert.equal(plugin.resolveId("react/jsx-dev-runtime", "C:\\app\\src\\App.tsx"), "\0oh-inspector:jsx-dev-runtime");
    assert.equal(plugin.resolveId("react/jsx-dev-runtime", "/app/node_modules/lib/index.js"), null);
    assert.equal(plugin.resolveId("react/jsx-dev-runtime", "C:\\app\\node_modules\\lib\\index.js"), null);
    assert.equal(plugin.resolveId("react/jsx-dev-runtime", "\0oh-inspector:jsx-dev-runtime"), null);
    assert.equal(plugin.resolveId("react/jsx-dev-runtime", undefined), null);
    assert.equal(plugin.resolveId("react/jsx-runtime", "/app/src/App.tsx"), null);
    assert.equal(plugin.resolveId("react", "/app/src/App.tsx"), null);
  });

  it("wraps another JSX import source's dev runtime, re-importing that same path", () => {
    const id = plugin.resolveId("@emotion/react/jsx-dev-runtime", "/app/src/App.tsx");
    assert.equal(id, "\0oh-inspector:jsx-dev-runtime:@emotion/react/jsx-dev-runtime");
    assert.match(plugin.load(id), /from "@emotion\/react\/jsx-dev-runtime"/);
    assert.equal(plugin.resolveId("@emotion/react/jsx-dev-runtime", id), null);
    assert.equal(plugin.resolveId("@emotion/react/jsx-dev-runtime", "/app/node_modules/@mui/x/index.js"), null);
    assert.equal(plugin.resolveId("@emotion/react/jsx-runtime", "/app/src/App.tsx"), null);
    assert.equal(plugin.resolveId("./jsx-dev-runtime", "/app/src/App.tsx"), null);
  });
});

describe("oh-inspector in a production build", () => {
  it("adds no source tags and no picker", async () => {
    const output = await build(config({ build: { write: false } }));
    const files = (Array.isArray(output) ? output : [output]).flatMap((result) => result.output);
    const text = files.map((file) => (file.type === "chunk" ? file.code : String(file.source))).join("\n");
    assert.ok(files.some((file) => file.fileName === "index.html"));
    assert.match(text, /Hello /, "the app itself is in the build");
    assert.doesNotMatch(text, /data-oh-source|oh-inspector/);
  });
});
