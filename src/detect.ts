/**
 * aft — framework detection
 *
 * Goal: feel like Vercel/Amplify auto-detect for common frontends.
 * Anything that produces a static folder can deploy today.
 * Next.js SSR deploys via OpenNext → Lambda + CloudFront — see PRODUCT.md.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

export type FrameworkId =
  | "static"
  | "vite"
  | "create-react-app"
  | "next-static"
  | "next-ssr"
  | "vue"
  | "unknown";

export type DetectedProject = {
  framework: FrameworkId;
  /** Human label shown in the CLI */
  label: string;
  /** Suggested output directory (dist / build / out) */
  outDir: string;
  /** npm script to run before deploy, if any */
  buildScript: string | null;
  /** true = safe to upload as static files to S3/CloudFront */
  staticDeployable: boolean;
  note?: string;
};

type Pkg = {
  name?: string;
  scripts?: Record<string, string>;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
};

function readPkg(cwd: string): Pkg | null {
  const path = join(cwd, "package.json");
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as Pkg;
  } catch {
    return null;
  }
}

function hasDep(pkg: Pkg, name: string) {
  return Boolean(pkg.dependencies?.[name] || pkg.devDependencies?.[name]);
}

function hasScript(pkg: Pkg, name: string) {
  return Boolean(pkg.scripts?.[name]);
}

export function detectProject(cwd = process.cwd()): DetectedProject {
  // Pure static site: index.html at root, no Node project.
  if (
    existsSync(join(cwd, "index.html")) &&
    !existsSync(join(cwd, "package.json"))
  ) {
    return {
      framework: "static",
      label: "Static HTML",
      outDir: ".",
      buildScript: null,
      staticDeployable: true,
    };
  }

  const pkg = readPkg(cwd);
  if (!pkg) {
    if (existsSync(join(cwd, "index.html"))) {
      return {
        framework: "static",
        label: "Static HTML",
        outDir: ".",
        buildScript: null,
        staticDeployable: true,
      };
    }
    return {
      framework: "unknown",
      label: "Unknown",
      outDir: "dist",
      buildScript: null,
      staticDeployable: false,
      note: "No package.json or index.html found.",
    };
  }

  // --- Next.js: static export vs SSR ---
  if (hasDep(pkg, "next")) {
    let outputExport = false;
    for (const f of ["next.config.js", "next.config.mjs", "next.config.ts"]) {
      const p = join(cwd, f);
      if (!existsSync(p)) continue;
      const text = readFileSync(p, "utf8");
      if (/output\s*:\s*['"]export['"]/.test(text)) {
        outputExport = true;
        break;
      }
    }

    if (outputExport) {
      return {
        framework: "next-static",
        label: "Next.js (static export)",
        outDir: "out",
        buildScript: hasScript(pkg, "build") ? "build" : null,
        staticDeployable: true,
        note: "Detected output: 'export' — deploys as static files.",
      };
    }

    return {
      framework: "next-ssr",
      label: "Next.js (SSR)",
      outDir: ".open-next",
      buildScript: hasScript(pkg, "build") ? "build" : null,
      staticDeployable: false,
      note:
        "Deploys via OpenNext → S3 + Lambda + CloudFront. aft runs the OpenNext build for you.",
    };
  }

  // --- Vite (React / Vue / Svelte / …) ---
  if (
    hasDep(pkg, "vite") ||
    existsSync(join(cwd, "vite.config.ts")) ||
    existsSync(join(cwd, "vite.config.js")) ||
    existsSync(join(cwd, "vite.config.mjs"))
  ) {
    return {
      framework: "vite",
      label: hasDep(pkg, "vue")
        ? "Vue (Vite)"
        : hasDep(pkg, "react")
          ? "React (Vite)"
          : "Vite",
      outDir: "dist",
      buildScript: hasScript(pkg, "build") ? "build" : null,
      staticDeployable: true,
    };
  }

  // --- CRA / Rsbuild (Polymerize Labs uses Rsbuild → build/) ---
  if (hasDep(pkg, "react-scripts") || hasDep(pkg, "@rsbuild/core")) {
    return {
      framework: "create-react-app",
      label: hasDep(pkg, "@rsbuild/core")
        ? "React (Rsbuild)"
        : "Create React App",
      outDir: "build",
      buildScript: hasScript(pkg, "build") ? "build" : null,
      staticDeployable: true,
      note: "Polymerize Labs frontend matches this shape (build/).",
    };
  }

  if (hasDep(pkg, "react") && hasScript(pkg, "build")) {
    const outDir = existsSync(join(cwd, "build"))
      ? "build"
      : existsSync(join(cwd, "dist"))
        ? "dist"
        : "build";
    return {
      framework: "create-react-app",
      label: "React",
      outDir,
      buildScript: "build",
      staticDeployable: true,
    };
  }

  if (hasDep(pkg, "vue")) {
    return {
      framework: "vue",
      label: "Vue",
      outDir: "dist",
      buildScript: hasScript(pkg, "build") ? "build" : null,
      staticDeployable: true,
    };
  }

  if (hasScript(pkg, "build")) {
    return {
      framework: "unknown",
      label: "Node app (has build script)",
      outDir: existsSync(join(cwd, "dist"))
        ? "dist"
        : existsSync(join(cwd, "build"))
          ? "build"
          : "dist",
      buildScript: "build",
      staticDeployable: true,
      note: "Will run npm run build and upload the output folder.",
    };
  }

  if (existsSync(join(cwd, "index.html"))) {
    return {
      framework: "static",
      label: "Static HTML",
      outDir: ".",
      buildScript: null,
      staticDeployable: true,
    };
  }

  return {
    framework: "unknown",
    label: "Unknown",
    outDir: "dist",
    buildScript: null,
    staticDeployable: false,
    note: "Could not detect a static frontend. Set dir in aft.json.",
  };
}
