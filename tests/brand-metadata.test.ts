import { readFileSync } from "node:fs";
import { renderDataQualityPage } from "../lib/data-quality-page";
import { describe, expect, it } from "vitest";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const serverSource = readFileSync(new URL("../server.ts", import.meta.url), "utf8");
const dataApiSource = readFileSync(new URL("../api-server/src/routes/data-api.ts", import.meta.url), "utf8");
const envSource = readFileSync(new URL("../lib/env.ts", import.meta.url), "utf8");
const sampleSeed = readFileSync(new URL("../scripts/seed-sample-posts.ts", import.meta.url), "utf8");
const roadmapCover = readFileSync(new URL("../scripts/roadmap_cover.html", import.meta.url), "utf8");
const dataQualityHtml = renderDataQualityPage({ origin: "https://mindspool.example" });
const appMetadata = JSON.parse(readFileSync(new URL("../metadata.json", import.meta.url), "utf8")) as { name: string };
const importModal = readFileSync(new URL("../ImportModal.tsx", import.meta.url), "utf8");
const runtimeEngine = readFileSync(new URL("../RuntimeEngine.tsx", import.meta.url), "utf8");
const brainChatRuntime = readFileSync(new URL("../runtime/BrainChatRuntime.tsx", import.meta.url), "utf8");
const messagesSource = readFileSync(new URL("../hooks/use-messages.ts", import.meta.url), "utf8");
const settingsSource = readFileSync(new URL("../pages/SettingsPage.tsx", import.meta.url), "utf8");
const manifest = JSON.parse(
  readFileSync(new URL("../public/manifest.webmanifest", import.meta.url), "utf8"),
) as { name: string; short_name: string; description: string };

describe("MindSpool public identity", () => {
  it("keeps browser and install metadata on the same product name", () => {
    expect(html).toContain("<title>MindSpool — Social Intelligence Network</title>");
    expect(html).toContain('name="application-name" content="MindSpool"');
    expect(html).toContain('name="apple-mobile-web-app-title" content="MindSpool"');
    expect(manifest.name).toContain("MindSpool");
    expect(manifest.short_name).toBe("MindSpool");
    expect(html).not.toMatch(/<title>Brain Drain/i);
  });

  it("uses MindSpool for app install metadata, import feedback and shared result text", () => {
    expect(appMetadata.name).toBe("MindSpool");
    expect(importModal).toContain("valid MindSpool Brain data");
    expect(importModal).not.toContain("Brain Builder");
    expect(runtimeEngine).toContain("Ran with MindSpool:");
    expect(runtimeEngine).toContain("using MindSpool!");
    expect(runtimeEngine).not.toContain("Brain Builder");
    expect(brainChatRuntime).toContain("Ran with MindSpool:");
    expect(brainChatRuntime).toContain("using MindSpool!");
    expect(brainChatRuntime).not.toContain("Brain Builder");
    expect(messagesSource).toContain("your MindSpool Brain coming along");
    expect(settingsSource).toContain("Customize how MindSpool looks on your device.");
    expect(settingsSource).toContain("mindspool-local-export-");
    expect(settingsSource).not.toContain("Brain Builder");
  });

  it("describes the product without the retired four-river messaging", () => {
    expect(manifest.description).toContain("social intelligence network");
    expect(manifest.description).not.toContain("4-river");
    expect(html).not.toContain("The Next Human LLM");
  });

  it("keeps server-rendered pages, crawler metadata, and seed copy on the MindSpool brand", () => {
    expect(dataQualityHtml).toContain("<title>Data Quality Report · MindSpool</title>");
    expect(dataQualityHtml).toContain('"name":"MindSpool Data Quality Report"');
    expect(dataQualityHtml).not.toContain("Brain Drain");

    expect(serverSource).toContain("`# MindSpool\\n");
    expect(serverSource).toContain("A social intelligence network for sharing ideas");
    expect(serverSource).not.toContain("`# Brain Drain");

    expect(dataApiSource).toContain('platform: "MindSpool"');
    expect(dataApiSource).not.toContain('platform: "Brain Drain"');
    expect(envSource).toContain('appName: "MindSpool"');
    expect(envSource).not.toContain('appName: "Brain Drain"');

    expect(sampleSeed).toContain("Welcome to MindSpool.");
    expect(sampleSeed).not.toContain("Welcome to Brain Drain.");
    expect(roadmapCover).toContain("<title>MindSpool — Production Roadmap Cover</title>");
    expect(roadmapCover).toContain('<div class="hero">Mind<br>Spool</div>');
    expect(roadmapCover).toContain('<span class="doc-id">MS-RMP-001</span>');
    expect(roadmapCover).toContain("An 8-phase engineering plan taking MindSpool");
    expect(roadmapCover).not.toContain("Brain Drain");
    expect(roadmapCover).not.toContain("BD-RMP-001");
  });

  it("documents Supabase Auth rather than the retired Firebase sign-in flow", () => {
    const terms = readFileSync(new URL("../public/terms-of-service.html", import.meta.url), "utf8");
    expect(terms).toContain("Supported sign-in is provided through Supabase Auth");
    expect(terms).toContain("verified Supabase user UUID as the canonical application identity");
    expect(terms).not.toContain("Supported sign-in is provided through Firebase Authentication");
  });
});
