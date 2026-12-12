import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

export const MAX_CODE_BYTES = 50 * 1024; // 50 KB
const COMPILE_TIMEOUT_MS = 10_000;
const EXECUTION_TIMEOUT_MS = 5000;
const MAX_OUTPUT_BYTES = 64 * 1024; // 64 KB

export interface CommandSpec {
  cmd: string;
  args: string[];
  env?: Record<string, string>;
}

export interface RunnerContext {
  filePath: string;
  outPath: string;
  workDir: string;
}

export interface LanguageRunnerConfig {
  filename: string;
  compile?: (ctx: RunnerContext) => CommandSpec;
  run: (ctx: RunnerContext) => CommandSpec;
}

/**
 * Declarative registry of supported backend-executed languages.
 * Add compiled or interpreted languages (e.g. go, cpp, csharp, java) here
 * without modifying the controller, router, or frontend runner logic.
 */
export const LANGUAGE_RUNNERS = {
  python: {
    filename: "main.py",
    run: ({ filePath }) => ({ cmd: "python3", args: ["-u", filePath] }),
  },
  go: {
    filename: "main.go",
    compile: ({ filePath, outPath }) => ({
      cmd: "go",
      args: ["build", "-o", outPath, filePath],
      env: {
        GOCACHE: path.join(os.tmpdir(), "bytesuite-gocache"),
        GOPATH: path.join(os.tmpdir(), "bytesuite-gopath"),
      },
    }),
    run: ({ outPath }) => ({ cmd: outPath, args: [] }),
  },
  cpp: {
    filename: "main.cpp",
    compile: ({ filePath, outPath }) => ({
      cmd: "g++",
      args: ["-std=c++17", "-O2", filePath, "-o", outPath],
    }),
    run: ({ outPath }) => ({ cmd: outPath, args: [] }),
  },
  java: {
    filename: "Main.java",
    compile: ({ filePath, workDir }) => ({
      cmd: "javac",
      args: ["-d", workDir, filePath],
    }),
    run: ({ workDir }) => ({
      cmd: "java",
      args: ["-cp", workDir, "Main"],
    }),
  },
  csharp: {
    filename: "Program.cs",
    compile: ({ filePath, outPath }) => ({
      cmd: "mcs",
      args: [`-out:${outPath}.exe`, filePath],
    }),
    run: ({ outPath }) => ({
      cmd: "mono",
      args: [`${outPath}.exe`],
    }),
  },
} as const satisfies Record<string, LanguageRunnerConfig>;

export type SupportedLanguage = keyof typeof LANGUAGE_RUNNERS;

export interface ExecuteResult {
  stdout: string;
  stderr: string;
  exitCode: number | null;
  timedOut: boolean;
  stage?: "compile" | "run";
}

export function isSupportedLanguage(lang: string): lang is SupportedLanguage {
  return Object.prototype.hasOwnProperty.call(LANGUAGE_RUNNERS, lang);
}

function runProcess(
  spec: CommandSpec,
  cwd: string,
  timeoutMs: number,
  maxOutputBytes: number
): Promise<{ stdout: string; stderr: string; exitCode: number | null; timedOut: boolean }> {
  return new Promise((resolve, reject) => {
    const child = spawn(spec.cmd, spec.args, {
      cwd,
      // Expose only PATH (and explicit tool-specific vars) so guest code cannot read backend secrets
      env: { PATH: process.env.PATH ?? "", ...spec.env },
      stdio: ["ignore", "pipe", "pipe"],
    });

    let stdout = "";
    let stderr = "";
    let totalBytes = 0;
    let truncated = false;
    let timedOut = false;
    let settled = false;

    const killChild = () => {
      if (!child.killed) {
        child.kill("SIGTERM");
        setTimeout(() => {
          if (!child.killed) {
            child.kill("SIGKILL");
          }
        }, 200).unref();
      }
    };

    const timer = setTimeout(() => {
      timedOut = true;
      killChild();
    }, timeoutMs);

    const appendChunk = (target: "stdout" | "stderr", chunk: Buffer) => {
      if (truncated) return;
      const remaining = maxOutputBytes - totalBytes;
      if (chunk.length > remaining) {
        const slice = chunk.subarray(0, Math.max(0, remaining)).toString("utf8");
        if (target === "stdout") stdout += slice;
        else stderr += slice;
        stderr += "\n[Output truncated: exceeded 64 KB limit]";
        totalBytes = maxOutputBytes;
        truncated = true;
        killChild();
        return;
      }
      totalBytes += chunk.length;
      const text = chunk.toString("utf8");
      if (target === "stdout") stdout += text;
      else stderr += text;
    };

    child.stdout.on("data", (chunk: Buffer) => appendChunk("stdout", chunk));
    child.stderr.on("data", (chunk: Buffer) => appendChunk("stderr", chunk));

    child.on("error", (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    });

    child.on("close", (exitCode) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, exitCode, timedOut });
    });
  });
}

/**
 * Executes user code in an isolated temporary directory with timeout and output caps.
 */
export async function executeCode(
  language: SupportedLanguage,
  code: string
): Promise<ExecuteResult> {
  const runner: LanguageRunnerConfig = LANGUAGE_RUNNERS[language];
  const workDir = await fs.mkdtemp(path.join(os.tmpdir(), "bytesuite-"));
  const filePath = path.join(workDir, runner.filename);
  const outPath = path.join(workDir, "main.out");
  const ctx: RunnerContext = { filePath, outPath, workDir };

  try {
    await fs.writeFile(filePath, code, "utf8");

    if (runner.compile) {
      const compileRes = await runProcess(
        runner.compile(ctx),
        workDir,
        COMPILE_TIMEOUT_MS,
        MAX_OUTPUT_BYTES
      );
      if (compileRes.timedOut || compileRes.exitCode !== 0) {
        return { ...compileRes, stage: "compile" };
      }
    }

    const runRes = await runProcess(
      runner.run(ctx),
      workDir,
      EXECUTION_TIMEOUT_MS,
      MAX_OUTPUT_BYTES
    );
    return { ...runRes, stage: "run" };
  } finally {
    await fs.rm(workDir, { recursive: true, force: true }).catch(() => {});
  }
}
