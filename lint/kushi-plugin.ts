// Kushi's own lint rules, loaded by Oxlint as a JS plugin (see .oxlintrc.json).
// Every message says how to fix the problem and which doc explains the rule.
import { existsSync, readFileSync } from "node:fs";
import { isBuiltin } from "node:module";
import path from "node:path";
import type { RuleTester } from "oxlint/plugins-dev";

type Rule = Parameters<RuleTester["run"]>[1];
type Visitor = ReturnType<Rule["create"] & {}>;
type ThrowStatement = Parameters<NonNullable<Visitor["ThrowStatement"]>>[0];
/** Any AST node, as Oxlint types the `parent` pointer. */
type AstNode = ThrowStatement["parent"];

const ERRORS_DOC = "docs/agents/errors.md";
const LAYERS_DOC = "docs/agents/coding-standards.md (模組分層)";
const PACKAGES_DOC = "docs/agents/coding-standards.md (套件)";

/** The name a function is known by: its own id, the variable, or the method it is assigned to. */
const functionName = (fn: AstNode): string | undefined => {
  if (
    fn.type !== "FunctionDeclaration" &&
    fn.type !== "FunctionExpression" &&
    fn.type !== "ArrowFunctionExpression"
  ) {
    return undefined;
  }
  if (fn.type !== "ArrowFunctionExpression" && fn.id != null) return fn.id.name;
  const parent = fn.parent;
  if (parent.type === "VariableDeclarator" && parent.id.type === "Identifier")
    return parent.id.name;
  if (
    (parent.type === "MethodDefinition" || parent.type === "Property") &&
    parent.key.type === "Identifier"
  ) {
    return parent.key.name;
  }
  return undefined;
};

/** Whether `node` sits inside a function whose name is in `allowed`. */
const isInsideFunctionNamed = (node: AstNode, allowed: ReadonlySet<string>): boolean => {
  for (let current: AstNode | null = node.parent; current != null; current = current.parent) {
    const name = functionName(current);
    if (name !== undefined && allowed.has(name)) return true;
  }
  return false;
};

/** Whether the file being linted is `src/lib/result/<file>`, home of the sanctioned exceptions. */
const isResultLibraryFile = (filename: string, file: string): boolean =>
  filename.split(path.sep).join("/").endsWith(`/src/lib/result/${file}`);

const THROW_ALLOWED_IN = new Set(["panic", "unreachable"]);

const noThrow: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Only `panic()` and `unreachable()` may `throw`." },
    messages: {
      noThrow:
        "`throw` is only allowed inside `panic()` / `unreachable()`. " +
        "Expected error (the user or environment can cause it): return `err(new SomeError(...))` " +
        "and declare it in the `Result<T, E>` return type. " +
        "Bug or broken invariant: call `panic(message)` from src/lib/result. " +
        `See ${ERRORS_DOC}.`,
    },
  },
  create: (context) => ({
    ThrowStatement: (node) => {
      const allowed =
        isResultLibraryFile(context.filename, "defect.ts") &&
        isInsideFunctionNamed(node, THROW_ALLOWED_IN);
      if (!allowed) {
        context.report({ node, messageId: "noThrow" });
      }
    },
  }),
};

const TRY_ALLOWED_IN = new Set(["tryCatch", "fromPromise"]);

const noTryCatch: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Only `tryCatch()` and `fromPromise()` may use `try/catch`." },
    messages: {
      noTryCatch:
        "`try/catch` is only allowed inside `tryCatch()` / `fromPromise()`. " +
        "Wrap the throwing call instead: `tryCatch(() => call(), (cause) => new SomeError(cause))`, " +
        "or `fromPromise(promise, (cause) => new SomeError(cause))` for async code, " +
        "then handle the returned Result. " +
        `See ${ERRORS_DOC}.`,
    },
  },
  create: (context) => ({
    TryStatement: (node) => {
      const allowed =
        isResultLibraryFile(context.filename, "boundary.ts") &&
        isInsideFunctionNamed(node, TRY_ALLOWED_IN);
      if (node.handler != null && !allowed) {
        context.report({ node, messageId: "noTryCatch" });
      }
    },
  }),
};

/**
 * `src/` layers, top (may be imported by everyone) to bottom. Each package's
 * `src/` holds some of them: @kushi/core lib to sync, @kushi/web the rest.
 */
const LAYERS = ["lib", "core", "editor/core", "sync", "editor/view", "adapters", "app"] as const;

/** The layer index of a path inside `src/`, or undefined if it is outside every layer. */
const layerOf = (srcRelative: string): number | undefined => {
  const posix = srcRelative.split(path.sep).join("/");
  if (posix.startsWith("../")) return undefined;
  // Entry files directly in src/ (main.tsx) belong to the app shell.
  if (!posix.includes("/")) return LAYERS.indexOf("app");
  const index = LAYERS.findIndex((layer) => posix.startsWith(`${layer}/`));
  return index === -1 ? undefined : index;
};

// oxlint passes native paths, but accept either separator so the rule (and its
// tests, which use POSIX paths) behave the same on Windows.
const findSrcRoot = (filename: string): string | undefined => {
  const at = filename.replaceAll("\\", "/").lastIndexOf("/src/");
  return at === -1 ? undefined : filename.slice(0, at + "/src".length);
};

const layerImports: Rule = {
  meta: {
    type: "problem",
    docs: { description: "Imports in `src/` only point down the layer order." },
    messages: {
      upward:
        "Layer `{{from}}` must not import from layer `{{to}}` ({{specifier}}). " +
        "Imports only point down: lib → core → editor/core → sync → editor/view → adapters → app. " +
        "Move what both need into `{{from}}` or a layer above it, or pass it in as a parameter. " +
        `See ${LAYERS_DOC}.`,
    },
  },
  create: (context) => {
    const srcRoot = findSrcRoot(context.filename);
    const fromLayer =
      srcRoot === undefined ? undefined : layerOf(path.relative(srcRoot, context.filename));

    const check = (node: AstNode, source: unknown): void => {
      if (srcRoot === undefined || fromLayer === undefined) return;
      if (typeof source !== "string" || !source.startsWith(".")) return;
      const target = path.resolve(path.dirname(context.filename), source);
      const toLayer = layerOf(path.relative(srcRoot, target));
      if (toLayer === undefined || toLayer <= fromLayer) return;
      context.report({
        node,
        messageId: "upward",
        data: { from: LAYERS[fromLayer] ?? "", to: LAYERS[toLayer] ?? "", specifier: source },
      });
    };

    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => check(node, node.source?.value),
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) =>
        check(node, node.source.type === "Literal" ? node.source.value : undefined),
    };
  },
};

type PackageJson = { readonly name: string; readonly dependencies: ReadonlySet<string> };

const DEPENDENCY_FIELDS = [
  "dependencies",
  "devDependencies",
  "peerDependencies",
  "optionalDependencies",
] as const;

const readPackageJson = (dir: string): PackageJson => {
  const json: unknown = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8"));
  const fields: Readonly<Record<string, unknown>> =
    typeof json === "object" && json !== null ? { ...json } : {};
  const name = typeof fields["name"] === "string" ? fields["name"] : "";
  const dependencies = DEPENDENCY_FIELDS.flatMap((field) => {
    const value = fields[field];
    return typeof value === "object" && value !== null ? Object.keys(value) : [];
  });
  return { name, dependencies: new Set(dependencies) };
};

/** The workspace package a file is in: its folder, package.json, and the root's. */
type Workspace = {
  readonly dir: string;
  readonly own: PackageJson;
  readonly root: PackageJson;
};

/** The nearest folder at or above `dir` that holds `file`. */
const findUp = (dir: string, file: string): string | undefined => {
  for (let current = dir; ; current = path.dirname(current)) {
    if (existsSync(path.join(current, file))) return current;
    if (path.dirname(current) === current) return undefined;
  }
};

/**
 * The workspace package that holds `filename`, or undefined for files of the
 * root package itself (scripts, lint, config) and files outside a workspace.
 */
const workspaceOf = (filename: string): Workspace | undefined => {
  const dir = findUp(path.dirname(filename), "package.json");
  const rootDir = findUp(path.dirname(filename), "pnpm-workspace.yaml");
  if (dir === undefined || rootDir === undefined || dir === rootDir) return undefined;
  return { dir, own: readPackageJson(dir), root: readPackageJson(rootDir) };
};

/** `react-dom/client` → `react-dom`, `@kushi/core/lib/x.ts` → `@kushi/core`. */
const packageName = (specifier: string): string => {
  const parts = specifier.split("/");
  return specifier.startsWith("@") ? parts.slice(0, 2).join("/") : (parts[0] ?? "");
};

const packageImports: Rule = {
  meta: {
    type: "problem",
    docs: {
      description:
        "A package imports only its declared dependencies, never another package's files.",
    },
    messages: {
      undeclared:
        "`{{dependency}}` is not a dependency of {{pkg}}. " +
        "Use what {{pkg}} depends on instead, or, if it really needs it, add `{{dependency}}` " +
        "to its package.json. The server and the CLI never depend on React or the editor's view. " +
        `See ${PACKAGES_DOC}.`,
      outside:
        "`{{specifier}}` reaches outside {{pkg}} into another package's files. " +
        "Import it from the package by name instead (`@kushi/core/...`), after adding it to " +
        "the package.json dependencies, or move the code into a package both may use. " +
        `See ${PACKAGES_DOC}.`,
    },
  },
  create: (context) => {
    const workspace = workspaceOf(context.filename);

    const check = (node: AstNode, source: unknown): void => {
      if (workspace === undefined || typeof source !== "string") return;
      const { dir, own, root } = workspace;
      if (source.startsWith(".")) {
        const target = path.resolve(path.dirname(context.filename), source);
        const relative = path.relative(dir, target);
        if (relative.startsWith("..") || path.isAbsolute(relative)) {
          context.report({
            node,
            messageId: "outside",
            data: { specifier: source, pkg: own.name },
          });
        }
        return;
      }
      if (isBuiltin(source) || source.startsWith("virtual:")) return;
      // `cloudflare:workers` and friends are the Workers runtime's own modules;
      // a package that runs there declares their types.
      const dependency = source.startsWith("cloudflare:")
        ? "@cloudflare/workers-types"
        : packageName(source);
      // The root package.json holds the shared tooling (Vitest, fast-check) every package's tests use.
      if (
        dependency === own.name ||
        own.dependencies.has(dependency) ||
        root.dependencies.has(dependency)
      ) {
        return;
      }
      context.report({ node, messageId: "undeclared", data: { dependency, pkg: own.name } });
    };

    return {
      ImportDeclaration: (node) => check(node, node.source.value),
      ExportNamedDeclaration: (node) => check(node, node.source?.value),
      ExportAllDeclaration: (node) => check(node, node.source.value),
      ImportExpression: (node) =>
        check(node, node.source.type === "Literal" ? node.source.value : undefined),
    };
  },
};

const plugin: { meta: { name: string }; rules: Record<string, Parameters<RuleTester["run"]>[1]> } =
  {
    meta: { name: "kushi" },
    rules: {
      "no-throw": noThrow,
      "no-try-catch": noTryCatch,
      "layer-imports": layerImports,
      "package-imports": packageImports,
    },
  };

export default plugin;
