import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { describe, expect, it } from "vitest";

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// The app's client entrypoints live at the repository root. The feed folder is
// also a first-class client runtime tree; omitting either allowed a scorer
// import to bypass this boundary check.
const clientRoots = ["components", "feed", "hooks", "pages", "lib", "src"];
const clientEntryFiles = ["main.tsx", "App.tsx", "ReportBugModal.tsx"];
const sourceExtensions = new Set([".ts", ".tsx", ".js", ".jsx"]);

function collectClientRuntimeFiles(location: string, output: string[] = []): string[] {
  if (!existsSync(location)) return output;
  const stat = statSync(location);
  if (!stat.isDirectory()) {
    if (sourceExtensions.has(path.extname(location)) && !/\.(?:test|spec)\.[^.]+$/.test(location)) {
      output.push(location);
    }
    return output;
  }

  for (const entry of readdirSync(location)) {
    const absolute = path.join(location, entry);
    const relative = path.relative(repositoryRoot, absolute).split(path.sep).join("/");
    if (relative === "lib/tsrg" || relative.startsWith("lib/tsrg/")) continue;
    if (entry === "node_modules" || entry === "dist" || entry === "build" || entry === "__tests__") continue;
    const childStat = statSync(absolute);
    if (childStat.isDirectory()) {
      collectClientRuntimeFiles(absolute, output);
      continue;
    }
    if (!sourceExtensions.has(path.extname(entry))) continue;
    if (/\.(?:test|spec)\.[^.]+$/.test(entry)) continue;
    output.push(absolute);
  }
  return output;
}

function isTsrgModuleSpecifier(value: string): boolean {
  return value.replace(/\\/g, "/").split("/").includes("tsrg");
}

function isStaticModuleSpecifier(node: ts.Expression): node is ts.StringLiteralLike {
  return ts.isStringLiteralLike(node) || ts.isNoSubstitutionTemplateLiteral(node);
}

function hasRuntimeTsrgImport(fileName: string, source: string): boolean {
  const extension = path.extname(fileName);
  const scriptKind = extension === ".tsx"
    ? ts.ScriptKind.TSX
    : extension === ".jsx"
      ? ts.ScriptKind.JSX
      : extension === ".js"
        ? ts.ScriptKind.JS
        : ts.ScriptKind.TS;
  const sourceFile = ts.createSourceFile(
    fileName,
    source,
    ts.ScriptTarget.Latest,
    true,
    scriptKind,
  );
  let found = false;

  const visit = (node: ts.Node): void => {
    if (found) return;

    if (ts.isImportDeclaration(node) && isStaticModuleSpecifier(node.moduleSpecifier)) {
      const clause = node.importClause;
      const runtimeBinding = !clause ||
        (!clause.isTypeOnly && (
          Boolean(clause.name) ||
          !clause.namedBindings ||
          ts.isNamespaceImport(clause.namedBindings) ||
          // An empty named-import clause still executes its module for side effects.
          clause.namedBindings.elements.length === 0 ||
          clause.namedBindings.elements.some((element) => !element.isTypeOnly)
        ));
      if (runtimeBinding && isTsrgModuleSpecifier(node.moduleSpecifier.text)) {
        found = true;
        return;
      }
    }

    if (ts.isExportDeclaration(node) && node.moduleSpecifier && isStaticModuleSpecifier(node.moduleSpecifier)) {
      const runtimeExport = !node.isTypeOnly && (
        !node.exportClause ||
        !ts.isNamedExports(node.exportClause) ||
        // An empty re-export clause still executes its source module.
        node.exportClause.elements.length === 0 ||
        node.exportClause.elements.some((element) => !element.isTypeOnly)
      );
      if (runtimeExport && isTsrgModuleSpecifier(node.moduleSpecifier.text)) {
        found = true;
        return;
      }
    }

    if (
      ts.isImportEqualsDeclaration(node) &&
      !node.isTypeOnly &&
      ts.isExternalModuleReference(node.moduleReference) &&
      node.moduleReference.expression &&
      isStaticModuleSpecifier(node.moduleReference.expression) &&
      isTsrgModuleSpecifier(node.moduleReference.expression.text)
    ) {
      found = true;
      return;
    }

    if (ts.isCallExpression(node) && node.arguments.length > 0) {
      const firstArgument = node.arguments[0];
      const isDynamicImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isCommonJsRequire = ts.isIdentifier(node.expression) && node.expression.text === "require";
      if (
        (isDynamicImport || isCommonJsRequire) &&
        isStaticModuleSpecifier(firstArgument) &&
        isTsrgModuleSpecifier(firstArgument.text)
      ) {
        found = true;
        return;
      }
    }

    ts.forEachChild(node, visit);
  };

  visit(sourceFile);
  return found;
}

describe("online TSRG client/server boundary", () => {
  it.each([
    ['import { rank } from "@/lib/tsrg/live-v1";', true],
    ['import "@/lib/tsrg/live-v1";', true],
    ['import {} from "@/lib/tsrg/live-v1";', true],
    ['export * from "../lib/tsrg/live-v1";', true],
    ['export {} from "../lib/tsrg/live-v1";', true],
    ['const scorer = import("@/lib/tsrg/live-v1");', true],
    ['const scorer = import(`@/lib/tsrg/live-v1`);', true],
    ['const scorer = require("@/lib/tsrg/live-v1");', true],
    ['const scorer = require(`@/lib/tsrg/live-v1`);', true],
    ['import type { LiveTsrgVote } from "@/lib/tsrg/live-v1";', false],
    ['export type { LiveTsrgVote } from "@/lib/tsrg/live-v1";', false],
    ['import { useState } from "react";', false],
  ])("detects only runtime TSRG dependency edges: %s", (source, expected) => {
    expect(hasRuntimeTsrgImport("fixture.ts", source)).toBe(expected);
  });

  it("keeps TSRG scoring and ranking modules out of client runtime imports", () => {
    const files = new Set<string>(clientEntryFiles
      .map((file) => path.join(repositoryRoot, file))
      .filter(existsSync));
    for (const root of clientRoots) {
      for (const file of collectClientRuntimeFiles(path.join(repositoryRoot, root))) {
        files.add(file);
      }
    }

    const violations: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      if (hasRuntimeTsrgImport(file, source)) {
        violations.push(path.relative(repositoryRoot, file));
      }
    }
    expect(violations).toEqual([]);
  });
});
