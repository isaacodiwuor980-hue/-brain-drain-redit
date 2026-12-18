import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

/**
 * Blueprint §0 / §8 Phase 0 — the "single writer per store" source rail.
 *
 * Local data lives in one IndexedDB database (`brainBuilder`, defined in
 * `lib/db.ts`). Without a rail, a second save path can appear and quietly
 * diverge from the first — the Bookmark/Bid defect (blueprint §4.2) was exactly
 * that. This test derives the write surface from source (never a hand list of
 * the code it is meant to guard), then requires the result to match a reviewed
 * registry frozen below. Any new writer — a new `idb.put`, a raw `readwrite`
 * transaction, a new store, a new bulk clear — fails until this file is edited
 * on purpose, and multi-writer stores must carry a written reason.
 */

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Application source that can reach browser storage. Server, SQL, test and
// tooling trees are not browser IndexedDB writers.
const EXCLUDED_DIRS = new Set([
  "node_modules",
  "dist",
  "build",
  "coverage",
  ".git",
  ".agents",
  ".claude",
  ".arena",
  ".cache",
  ".vite",
  "test-results",
  "playwright-report",
  "api-server",
  "supabase",
  "scripts",
  "tests",
  "public",
  "upload",
  "docs",
  "download",
  "netlify",
  "worker",
]);

// ── Reviewed registry (the frozen expectation) ──────────────────────────────

/**
 * Every store of the app database that has at least one writer module, with the
 * exact set of modules allowed to write it. Single-writer stores have one entry;
 * multi-writer stores repeat the modules and must also appear in
 * MULTI_WRITER_REASONS below.
 */
const STORE_WRITERS: Record<string, readonly string[]> = {
  analytics_events: ["lib/analytics.ts", "lib/local-analytics-control.ts"],
  boards: ["hooks/use-boards.ts"],
  brains: [
    "BrainCard.tsx",
    "BrainDrawer.tsx",
    "RuntimeEngine.tsx",
    "ShareBrainModal.tsx",
    "feed/PostCreator.tsx",
    "hooks/use-brain-repo.ts",
    "hooks/use-database.ts",
    "lib/delete-brain.ts",
  ],
  branches: ["BrainDrawer.tsx", "RuntimeEngine.tsx", "hooks/use-brain-repo.ts"],
  checkins: ["pages/CommunityPage.tsx"],
  comments: ["hooks/use-comments.ts"],
  communities: ["hooks/use-communities.ts"],
  conversations: ["hooks/use-messages.ts"],
  daily_challenges: ["hooks/use-daily-challenges.ts"],
  habits: ["NodeEditor.tsx", "hooks/use-habits.ts"],
  leaderboards: ["hooks/use-leaderboard.ts"],
  library_entries: ["pages/CommunityPage.tsx"],
  messages: ["hooks/use-messages.ts"],
  milestones: ["hooks/use-missions.ts"],
  missions: ["hooks/use-missions.ts"],
  nodes: [
    "BrainDrawer.tsx",
    "RuntimeEngine.tsx",
    "ShareBrainModal.tsx",
    "feed/PostCreator.tsx",
    "hooks/use-brain-repo.ts",
    "hooks/use-database.ts",
    "lib/delete-brain.ts",
  ],
  notifications: ["hooks/use-notifications.ts"],
  pathways: ["hooks/use-pathways.ts"],
  pins: ["hooks/use-boards.ts"],
  posts: [
    "hooks/use-comments.ts",
    "hooks/use-my-posts.ts",
    "hooks/use-pathways.ts",
    "hooks/use-social.ts",
  ],
  profile: ["auth/AuthContext.tsx"],
  realtime_sessions: [
    "feed/LiveSessionBanner.tsx",
    "hooks/use-active-sessions.ts",
    "hooks/use-realtime-session.ts",
  ],
  saved_posts: ["hooks/use-saved-posts.ts"],
  settings: [
    "hooks/use-profile.ts",
    "lib/local-analytics-control.ts",
    "lib/user-data.ts",
    "pages/SettingsPage.tsx",
  ],
  skills: ["SkillExtractModal.tsx", "hooks/use-skills.ts"],
  stories: ["hooks/use-stories.ts"],
  topics: ["hooks/use-topics.ts"],
  user_challenge_attempts: ["hooks/use-daily-challenges.ts"],
};

/**
 * Stores declared by `lib/db.ts` that nothing writes. They are kept so an
 * upgrade never drops a store (`bookmark_collections` is the deprecated
 * scaffolding from §4.3); this list fails if one of them suddenly gains a
 * writer, or if a new store is added without a decision.
 */
const NEVER_WRITTEN_STORES = [
  "bookmark_collections",
  "books",
  "brain_contributions",
  "brain_dna",
  "brain_wills",
  "confidence_scores",
  "connections",
  "decision_trails",
  "disputes",
  "drain_entries",
  "edit_history",
  "identity_proofs",
  "impact_nodes",
  "knowledge_artifacts",
  "moderation_log",
  "provenance_chain",
  "pull_requests",
  "reputation",
  "transformation_milestones",
  "user_achievements",
  "verification_records",
  "xp_events",
];

/**
 * Why more than one module writes the same store. Every entry is a reviewed
 * decision: either the modules own disjoint records/keys, or one of them is the
 * hard-disabled legacy maintenance path. A new multi-writer store needs its own
 * reason here, not a silent allowance.
 */
const MULTI_WRITER_REASONS: Record<string, string> = {
  analytics_events:
    "lib/analytics.ts prunes via idb.deleteAll; lib/local-analytics-control.ts owns the browser-wide consent key and records/clears events in the same transaction as settings.",
  brains:
    "Field-level edits to one Brain record from the card (favorite), drawer (visibility/links/sources), runtime engine (default branch), share/import/composer paths and the owner-scoped delete helper — one store, no second save model.",
  branches:
    "RuntimeEngine.tsx creates a missing default main branch; hooks/use-brain-repo.ts owns every other branch operation through the db.ts composite helpers and its own update write.",
  habits:
    "NodeEditor.tsx creates a habit from the template editor; hooks/use-habits.ts owns every other habit write.",
  nodes:
    "Written only by owner-checked composite helpers in lib/db.ts (save/delete/cache/hydrate/branch snapshots) called from Brain lifecycle modules — no module writes a Node directly.",
  posts:
    "hooks/use-social.ts owns feed post writes, hooks/use-comments.ts maintains the denormalized commentCount, hooks/use-pathways.ts publishes a milestone scenario post, hooks/use-my-posts.ts deletes only an owner-verified local post from the \"your posts on this device\" surface.",
  realtime_sessions:
    "feed/LiveSessionBanner.tsx creates a session, hooks/use-realtime-session.ts persists session updates, hooks/use-active-sessions.ts seeds DEV-only sample sessions when none exist.",
  settings:
    "Disjoint owner-scoped keys: hooks/use-profile.ts writes app-settings:<owner>, lib/user-data.ts writes personality-test:<owner>, pages/SettingsPage.tsx writes privacy-settings:<owner>, and lib/local-analytics-control.ts owns the browser-wide local-analytics-control-v1 consent key.",
  skills:
    "hooks/use-skills.ts owns create/submit/publish/delete; SkillExtractModal.tsx overwrites auto-extracted steps straight after creation through a dynamic import of idb.",
};

// ── Source discovery ─────────────────────────────────────────────────────────

function collectAppSource(location: string, output: string[] = []): string[] {
  for (const entry of readdirSync(location)) {
    if (EXCLUDED_DIRS.has(entry)) continue;
    const absolute = path.join(location, entry);
    const stat = statSync(absolute);
    if (stat.isDirectory()) {
      collectAppSource(absolute, output);
      continue;
    }
    if (!/\.(ts|tsx)$/.test(entry)) continue;
    if (/\.(test|spec)\.(ts|tsx)$/.test(entry)) continue;
    if (entry.endsWith(".d.ts")) continue;
    output.push(path.relative(repositoryRoot, absolute).split(path.sep).join("/"));
  }
  return output;
}

function sourceFile(relativePath: string): ts.SourceFile {
  const text = readFileSync(path.join(repositoryRoot, relativePath), "utf8");
  return ts.createSourceFile(
    relativePath,
    text,
    ts.ScriptTarget.Latest,
    true,
    relativePath.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
}

function visit(node: ts.Node, fn: (node: ts.Node) => void): void {
  fn(node);
  ts.forEachChild(node, (child) => visit(child, fn));
}

function literalText(node: ts.Node | undefined): string | null {
  if (!node) return null;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text;
  return null;
}

function propertyName(node: ts.PropertyName | undefined): string | null {
  if (!node) return null;
  if (ts.isIdentifier(node) || ts.isStringLiteral(node)) return node.text;
  return null;
}

// ── Derive the write API from lib/db.ts ──────────────────────────────────────

interface WriteMethod {
  kind: "store-argument" | "composite" | "bulk";
  stores: string[];
}

interface DbSurface {
  databaseName: string | null;
  schemaStores: Set<string>;
  writeMethods: Map<string, WriteMethod>;
}

function readDbSurface(): DbSurface {
  const db = sourceFile("lib/db.ts");
  let databaseName: string | null = null;
  const schemaStores = new Set<string>();
  const writeMethods = new Map<string, WriteMethod>();

  for (const statement of db.statements) {
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (!ts.isIdentifier(declaration.name)) continue;
        if (declaration.name.text === "DB_NAME") databaseName = literalText(declaration.initializer);
        if (declaration.name.text !== "idb") continue;
        const initializer = declaration.initializer;
        if (!initializer || !ts.isObjectLiteralExpression(initializer)) continue;
        for (const property of initializer.properties) {
          const name = propertyName(property.name);
          if (!name) continue;
          let parameters: readonly ts.ParameterDeclaration[] = [];
          let body: ts.Node | undefined;
          if (ts.isMethodDeclaration(property)) {
            parameters = property.parameters;
            body = property.body;
          } else if (
            ts.isPropertyAssignment(property) &&
            (ts.isArrowFunction(property.initializer) || ts.isFunctionExpression(property.initializer))
          ) {
            parameters = property.initializer.parameters;
            body = property.initializer.body;
          }
          if (!body) continue;
          const bodyText = body.getText(db);
          // Only methods that open a readwrite transaction can mutate a store.
          if (!/["']readwrite["']/.test(bodyText)) continue;
          if (parameters[0]?.name.getText(db) === "storeName") {
            writeMethods.set(name, { kind: "store-argument", stores: [] });
            continue;
          }
          const stores = new Set<string>();
          let resolvable = true;
          visit(body, (node) => {
            if (
              ts.isCallExpression(node) &&
              ts.isPropertyAccessExpression(node.expression) &&
              node.expression.name.text === "transaction"
            ) {
              const [first, second] = node.arguments;
              if (second && literalText(second) !== "readwrite") return;
              const single = literalText(first);
              if (single) {
                stores.add(single);
                return;
              }
              if (first && ts.isArrayLiteralExpression(first)) {
                const names = first.elements.map((element) => literalText(element));
                if (names.every((value): value is string => value !== null)) {
                  for (const value of names) stores.add(value);
                  return;
                }
              }
              resolvable = false;
            }
          });
          if (resolvable && stores.size > 0) {
            writeMethods.set(name, { kind: "composite", stores: [...stores].sort() });
          } else {
            writeMethods.set(name, { kind: "bulk", stores: [] });
          }
        }
      }
    }
    visit(statement, (node) => {
      if (
        ts.isCallExpression(node) &&
        ts.isPropertyAccessExpression(node.expression) &&
        node.expression.name.text === "createObjectStore"
      ) {
        const name = literalText(node.arguments[0]);
        if (name) schemaStores.add(name);
      }
    });
  }

  return { databaseName, schemaStores, writeMethods };
}

// ── Resolve store arguments in application modules ───────────────────────────

interface ModuleFacts {
  file: ts.SourceFile;
  strings: Map<string, string>;
  objects: Map<string, Map<string, string>>;
  importedNames: Map<string, { file: string; exported: string }>;
}

function resolveModulePath(fromFile: string, specifier: string): string | null {
  let target: string;
  if (specifier.startsWith("@/")) target = specifier.slice(2);
  else if (specifier.startsWith(".")) target = path.posix.join(path.posix.dirname(fromFile), specifier);
  else return null;
  for (const candidate of [target, `${target}.ts`, `${target}.tsx`, `${target}/index.ts`, `${target}/index.tsx`]) {
    try {
      if (statSync(path.join(repositoryRoot, candidate)).isFile()) return candidate;
    } catch {
      /* not a file in the repository */
    }
  }
  return null;
}

const moduleCache = new Map<string, ModuleFacts>();
const sourceTextCache = new Map<string, string>();

function readSourceText(relativePath: string): string {
  if (!sourceTextCache.has(relativePath)) {
    sourceTextCache.set(relativePath, readFileSync(path.join(repositoryRoot, relativePath), "utf8"));
  }
  return sourceTextCache.get(relativePath) as string;
}

function readModuleFacts(relativePath: string): ModuleFacts {
  const cached = moduleCache.get(relativePath);
  if (cached) return cached;

  const file = sourceFile(relativePath);
  const strings = new Map<string, string>();
  const objects = new Map<string, Map<string, string>>();
  const importedNames = new Map<string, { file: string; exported: string }>();

  visit(file, (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer) {
      const literal = literalText(node.initializer);
      if (literal !== null) strings.set(node.name.text, literal);
      if (ts.isObjectLiteralExpression(node.initializer)) {
        const entries = new Map<string, string>();
        for (const property of node.initializer.properties) {
          if (!ts.isPropertyAssignment(property)) continue;
          const key = propertyName(property.name);
          const value = literalText(property.initializer);
          if (key !== null && value !== null) entries.set(key, value);
        }
        if (entries.size > 0) objects.set(node.name.text, entries);
      }
    }
    if (
      ts.isImportDeclaration(node) &&
      node.importClause &&
      ts.isStringLiteral(node.moduleSpecifier)
    ) {
      const target = resolveModulePath(relativePath, node.moduleSpecifier.text);
      if (!target) return;
      const bindings = node.importClause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          importedNames.set(element.name.text, {
            file: target,
            exported: (element.propertyName ?? element.name).text,
          });
        }
      }
    }
  });

  const facts: ModuleFacts = { file, strings, objects, importedNames };
  moduleCache.set(relativePath, facts);
  return facts;
}

function exportedString(relativePath: string, exported: string): string | null {
  const text = readSourceText(relativePath);
  const pattern = new RegExp(
    `export\\s+const\\s+${exported}\\s*(?::[^=]+)?=\\s*["'\`]([^"'\`]*)["'\`]`,
  );
  return text.match(pattern)?.[1] ?? null;
}

function exportedObject(relativePath: string, exported: string): Map<string, string> | null {
  const text = readSourceText(relativePath);
  const pattern = new RegExp(
    `export\\s+const\\s+${exported}\\s*(?::[^=]+)?=\\s*\\{([\\s\\S]*?)\\};`,
  );
  const body = text.match(pattern)?.[1];
  if (!body) return null;
  const entries = new Map<string, string>();
  for (const match of body.matchAll(/([A-Za-z_$][\w$]*)\s*:\s*["'`]([^"'`]*)["'`]/g)) {
    entries.set(match[1], match[2]);
  }
  return entries;
}

function resolveString(
  module: ModuleFacts,
  name: string,
  seen: Set<string> = new Set(),
): string | null {
  const local = module.strings.get(name);
  if (local !== undefined) return local;
  const imported = module.importedNames.get(name);
  if (!imported) return null;
  const key = `${imported.file}:${imported.exported}`;
  if (seen.has(key)) return null;
  seen.add(key);
  return exportedString(imported.file, imported.exported);
}

function exportedStringArray(relativePath: string, name: string): string[] | null {
  let found: string[] | null = null;
  const file = readModuleFacts(relativePath).file;
  visit(file, (node) => {
    if (found) return;
    if (!ts.isVariableDeclaration(node) || !ts.isIdentifier(node.name) || node.name.text !== name) return;
    let initializer = node.initializer;
    while (initializer && (ts.isAsExpression(initializer) || ts.isSatisfiesExpression(initializer))) {
      initializer = initializer.expression;
    }
    if (!initializer || !ts.isArrayLiteralExpression(initializer)) return;
    const values = initializer.elements.map((element) => literalText(element));
    if (values.every((value): value is string => value !== null)) found = values;
  });
  return found;
}

function resolveStoreExpression(
  module: ModuleFacts,
  expression: ts.Expression | undefined,
): string[] | null {
  if (!expression) return null;
  let current: ts.Expression = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isNonNullExpression(current)
  ) {
    current = current.expression;
  }
  const literal = literalText(current);
  if (literal !== null) return [literal];
  if (ts.isIdentifier(current)) {
    const value = resolveString(module, current.text);
    return value === null ? null : [value];
  }
  if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.expression)) {
    const objectName = current.expression.text;
    const key = current.name.text;
    const local = module.objects.get(objectName);
    if (local?.has(key)) return [local.get(key) as string];
    const imported = module.importedNames.get(objectName);
    if (imported) {
      const object = exportedObject(imported.file, imported.exported);
      if (object?.has(key)) return [object.get(key) as string];
    }
    return null;
  }
  if (ts.isArrayLiteralExpression(current)) {
    const values: string[] = [];
    for (const element of current.elements) {
      const resolved = resolveStoreExpression(module, element);
      if (!resolved) return null;
      values.push(...resolved);
    }
    return values;
  }
  return null;
}

// ── Scan every application module ────────────────────────────────────────────

interface ScanResult {
  writers: Map<string, Set<string>>;
  unresolved: string[];
  bulkCallers: string[];
  rawTransactions: Array<{ file: string; stores: string[] }>;
  rawDatabaseOpens: Array<{ file: string; argument: string | null }>;
}

function scan(db: DbSurface): ScanResult {
  const writers = new Map<string, Set<string>>();
  const unresolved: string[] = [];
  const bulkCallers: string[] = [];
  const rawTransactions: Array<{ file: string; stores: string[] }> = [];
  const rawDatabaseOpens: Array<{ file: string; argument: string | null }> = [];

  const addWriter = (store: string, file: string) => {
    if (!writers.has(store)) writers.set(store, new Set());
    (writers.get(store) as Set<string>).add(file);
  };

  for (const relativePath of collectAppSource(repositoryRoot)) {
    if (relativePath === "lib/db.ts") continue;
    const text = readSourceText(relativePath);
    if (!/\bidb\b|openDB\(|indexedDB\.open/.test(text)) continue;
    const module = readModuleFacts(relativePath);

    visit(module.file, (node) => {
      if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
        const callee = node.expression;
        if (ts.isIdentifier(callee.expression)) {
          const receiver = callee.expression.text;
          const method = callee.name.text;
          if (receiver === "idb" && db.writeMethods.has(method)) {
            const info = db.writeMethods.get(method) as WriteMethod;
            if (info.kind === "store-argument") {
              const stores = resolveStoreExpression(module, node.arguments[0]);
              if (!stores) {
                unresolved.push(`${relativePath}: idb.${method}(${node.arguments[0]?.getText(module.file).slice(0, 60) ?? ""})`);
              } else {
                for (const store of stores) addWriter(store, relativePath);
              }
            } else if (info.kind === "composite") {
              for (const store of info.stores) addWriter(store, relativePath);
            } else {
              bulkCallers.push(`${relativePath}:${method}`);
            }
            return;
          }
          if (receiver === "indexedDB" && method === "open") {
            rawDatabaseOpens.push({
              file: relativePath,
              argument: node.arguments[0]?.getText(module.file) ?? null,
            });
          }
        }
        if (callee.name.text === "transaction") {
          const [first, second] = node.arguments;
          if (!second || literalText(second) !== "readwrite") return;
          const stores = resolveStoreExpression(module, first);
          if (!stores) {
            unresolved.push(
              `${relativePath}: transaction(${first?.getText(module.file).slice(0, 60) ?? ""}, "readwrite")`,
            );
            return;
          }
          rawTransactions.push({ file: relativePath, stores });
          // The unwired sync experiment opens its own database, so its
          // `documents` store is not part of the app database's registry.
          if (relativePath !== "lib/brain-sync-local-experiment.ts") {
            for (const store of stores) addWriter(store, relativePath);
          }
        }
      }
    });
  }

  return { writers, unresolved, bulkCallers, rawTransactions, rawDatabaseOpens };
}

// ── The rail ─────────────────────────────────────────────────────────────────

const dbSurface = readDbSurface();
const scanResult = scan(dbSurface);

describe("IndexedDB write surface derived from lib/db.ts", () => {
  it("resolves the database name and every write method without guessing", () => {
    expect(dbSurface.databaseName).toBe("brainBuilder");
    expect([...dbSurface.writeMethods.entries()].sort()).toEqual(
      [
        ["cacheNewBrains", { kind: "composite", stores: ["brains"] }],
        ["clear", { kind: "store-argument", stores: [] }],
        ["clearAll", { kind: "bulk", stores: [] }],
        ["clearAllStrict", { kind: "bulk", stores: [] }],
        ["clearOwnedLocalData", { kind: "bulk", stores: [] }],
        ["delete", { kind: "store-argument", stores: [] }],
        ["deleteAll", { kind: "store-argument", stores: [] }],
        ["deleteBrainWithNodes", { kind: "composite", stores: ["brains", "nodes"] }],
        ["deleteLocalBrainBranch", { kind: "composite", stores: ["brains", "branches", "nodes"] }],
        ["deleteMissionWithMilestones", { kind: "composite", stores: ["milestones", "missions"] }],
        ["deleteStrict", { kind: "store-argument", stores: [] }],
        ["ensureLocalBrainDefaultBranch", { kind: "composite", stores: ["brains", "branches"] }],
        ["forkLocalBrainBranch", { kind: "composite", stores: ["brains", "branches", "nodes"] }],
        ["hydrateCloudBrain", { kind: "composite", stores: ["brains", "nodes"] }],
        ["put", { kind: "store-argument", stores: [] }],
        ["putAll", { kind: "store-argument", stores: [] }],
        ["putAllStrict", { kind: "store-argument", stores: [] }],
        ["putStrict", { kind: "store-argument", stores: [] }],
        ["renameLocalBrainBranch", { kind: "composite", stores: ["brains", "branches", "nodes"] }],
        ["resetOwnedDailyMission", { kind: "composite", stores: ["milestones", "missions"] }],
        ["saveBrainWithNodes", { kind: "composite", stores: ["brains", "nodes"] }],
        ["saveLocalBrainBranchSnapshot", { kind: "composite", stores: ["brains", "branches", "nodes"] }],
        ["saveMissionWithMilestones", { kind: "composite", stores: ["milestones", "missions"] }],
        ["setLocalBrainDefaultBranch", { kind: "composite", stores: ["brains", "branches", "nodes"] }],
        ["toggleOwnedMissionMilestone", { kind: "composite", stores: ["milestones", "missions"] }],
      ].sort(),
    );
  });

  it("resolves every writer call; an unresolvable store argument is a failure", () => {
    expect(scanResult.unresolved).toEqual([]);
  });
});

describe("single writer per store", () => {
  it("matches the reviewed store → writer registry exactly", () => {
    const actual: Record<string, string[]> = {};
    for (const store of [...scanResult.writers.keys()].sort()) {
      actual[store] = [...(scanResult.writers.get(store) as Set<string>)].sort();
    }
    const expected: Record<string, string[]> = {};
    for (const store of Object.keys(STORE_WRITERS).sort()) {
      expected[store] = [...STORE_WRITERS[store]].sort();
    }
    expect(actual).toEqual(expected);
  });

  it("writes the raw-transaction stores into the same registry", () => {
    // lib/local-analytics-control.ts uses openDB() directly; its stores must be
    // accounted for by the registry above, not hidden behind the idb wrapper.
    const rawStores = new Map<string, Set<string>>();
    for (const transaction of scanResult.rawTransactions) {
      if (transaction.file === "lib/brain-sync-local-experiment.ts") continue; // separate database, asserted below
      for (const store of transaction.stores) {
        if (!rawStores.has(store)) rawStores.set(store, new Set());
        (rawStores.get(store) as Set<string>).add(transaction.file);
      }
    }
    expect([...rawStores.keys()].sort()).toEqual(["analytics_events", "settings"]);
    for (const [store, files] of rawStores) {
      for (const file of files) {
        expect(STORE_WRITERS[store]).toContain(file);
      }
    }
  });

  it("accounts for every schema store: either a writer set or never written", () => {
    const declared = [...dbSurface.schemaStores].sort();
    const accounted = [
      ...Object.keys(STORE_WRITERS),
      ...NEVER_WRITTEN_STORES,
    ].sort();
    expect(accounted).toEqual(declared);
    expect(new Set(accounted).size).toBe(accounted.length);

    // Nothing may be written that the schema does not declare.
    for (const store of scanResult.writers.keys()) {
      expect(dbSurface.schemaStores.has(store), `undeclared store ${store}`).toBe(true);
    }
    // The deprecated bookmark store stays dead (§4.3).
    expect(scanResult.writers.has("bookmark_collections")).toBe(false);
  });

  it("documents a reason for every store with more than one writer", () => {
    const multiWriter = Object.entries(STORE_WRITERS)
      .filter(([, files]) => files.length > 1)
      .map(([store]) => store)
      .sort();
    expect(Object.keys(MULTI_WRITER_REASONS).sort()).toEqual(multiWriter);
    for (const [store, reason] of Object.entries(MULTI_WRITER_REASONS)) {
      expect(reason.length, `reason for ${store}`).toBeGreaterThan(40);
    }
  });

  it("keeps the parity-owned single-writer stores single-writer", () => {
    // Blueprint §6.3–6.5: one save model, one profile editor, one role vocabulary.
    for (const store of [
      "saved_posts",
      "boards",
      "pins",
      "communities",
      "conversations",
      "messages",
      "missions",
      "milestones",
      "pathways",
      "stories",
      "daily_challenges",
      "user_challenge_attempts",
      "leaderboards",
      "profile",
    ] as const) {
      expect(STORE_WRITERS[store], `missing registry entry for ${store}`).toHaveLength(1);
      expect(scanResult.writers.get(store)?.size).toBe(1);
    }
    // Boards and pins share one module, as do conversations and messages.
    expect(STORE_WRITERS.boards).toEqual(["hooks/use-boards.ts"]);
    expect(STORE_WRITERS.pins).toEqual(["hooks/use-boards.ts"]);
    expect(STORE_WRITERS.conversations).toEqual(["hooks/use-messages.ts"]);
    expect(STORE_WRITERS.messages).toEqual(["hooks/use-messages.ts"]);
    expect(STORE_WRITERS.saved_posts).toEqual(["hooks/use-saved-posts.ts"]);
  });
});

describe("containment of the wider write surface", () => {
  it("opens only the app database, plus one unwired experiment in its own database", () => {
    expect(scanResult.rawDatabaseOpens.map((entry) => entry.file)).toEqual([
      "lib/brain-sync-local-experiment.ts",
    ]);
    const experiment = readSourceText("lib/brain-sync-local-experiment.ts");
    const experimentName = experiment.match(/const DB_NAME\s*=\s*"([^"]+)"/)?.[1];
    expect(experimentName).toBe("brainBuilderSyncExperiment");
    expect(experimentName).not.toBe(dbSurface.databaseName);
  });

  it("reaches owner-scoped clears only from the two reviewed, gated callers", () => {
    // F6: the device-wide `idb.clearAll` refresh was replaced by the
    // owner-scoped primitive, so no application module may call `clearAll` at
    // all — both remaining bulk clears are explicitly owner-scoped.
    expect(scanResult.bulkCallers.sort()).toEqual([
      "lib/data-maintenance.ts:clearOwnedLocalData",
      "pages/SettingsPage.tsx:clearOwnedLocalData",
    ]);
    const maintenance = readSourceText("lib/data-maintenance.ts");
    expect(maintenance).toContain("idb.clearOwnedLocalData(ownerId)");
    expect(maintenance).not.toMatch(/idb\.clearAll(Strict)?\s*\(/);
    // Refresh-local-data stays behind the AdminGateDialog phrase, and may not
    // wipe the signed-in profile or shared preferences.
    const settingsPage = readSourceText("pages/SettingsPage.tsx");
    expect(settingsPage).toContain("AdminGateDialog");
    expect(settingsPage).toContain("refreshLocalData");
    expect(settingsPage).toContain("Other accounts on this browser, unowned legacy records");
    // Account-scoped clearing must demand an owner and a confirm.
    expect(settingsPage).toContain("Account-scoped clearing requires an active account");
    expect(settingsPage).toContain("idb.clearOwnedLocalData(ownerId)");
    // `clearOwnedLocalData`'s own store list must still exclude the profile and
    // shared settings stores.
    const ownedStores = exportedStringArray("lib/db.ts", "OWNED_LOCAL_DATA_STORES");
    if (ownedStores) {
      expect(ownedStores).not.toContain("profile");
      expect(ownedStores).not.toContain("settings");
    }
  });

  it("retires the hard-disabled hive-mind writers and keeps only the pure source-link helper", () => {
    // F13: lib/hive-mind.ts (pruning, fossilization, fork, reactivation) was
    // hard-disabled at every entry point and never invoked. It has been
    // deleted along with its smoke test; the single live helper it exported
    // moved to lib/source-links.ts so no module can reach a hidden writer.
    for (const file of collectAppSource(repositoryRoot)) {
      expect(/from ["'][^"']*hive-mind["']/.test(readSourceText(file)), file).toBe(false);
    }
    const helpers = collectAppSource(repositoryRoot).filter((file) =>
      /from ["'][^"']*source-links["']/.test(readSourceText(file)),
    );
    expect(helpers).toEqual(["hooks/use-comments.ts"]);
    expect(readSourceText("hooks/use-comments.ts")).toContain(
      'import { countSourceLinks } from "@/lib/source-links";',
    );
    // The surviving helper is pure: it must not touch storage or timers.
    const sourceLinks = readSourceText("lib/source-links.ts");
    expect(sourceLinks).not.toContain("idb");
    expect(sourceLinks).not.toContain("setTimeout");
    expect(sourceLinks).not.toContain("localStorage");
  });
});
