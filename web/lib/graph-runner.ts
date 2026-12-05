// Runs the Python scripts in /graph as child processes. Local only (fine for the hackathon).
import "server-only";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";

const GRAPH_DIR = path.resolve(process.cwd(), "..", "graph");

function pythonBin(): string {
  if (process.env.PYTHON_BIN) return process.env.PYTHON_BIN;
  const venv = process.platform === "win32"
    ? path.join(GRAPH_DIR, ".venv", "Scripts", "python.exe")
    : path.join(GRAPH_DIR, ".venv", "bin", "python");
  return existsSync(venv) ? venv : "python";
}

export type PythonResult = { code: number; stdout: string; stderr: string; result?: unknown };

export function runGraphScript(script: string, args: string[] = [], timeoutMs = 120_000): Promise<PythonResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonBin(), [script, ...args], { cwd: GRAPH_DIR, env: process.env });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d) => (stdout += d));
    child.stderr.on("data", (d) => (stderr += d));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      const line = stdout.split(/\r?\n/).find((l) => l.startsWith("RESULT "));
      const result = line ? JSON.parse(line.slice("RESULT ".length)) : undefined;
      if (code !== 0) return reject(new Error(`${script} exited ${code}: ${stderr || stdout}`));
      resolve({ code: code ?? 0, stdout, stderr, result });
    });
  });
}
