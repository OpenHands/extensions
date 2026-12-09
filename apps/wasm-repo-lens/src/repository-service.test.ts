import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  gatherRepositorySnapshot,
  isValidWorkspacePath,
  listWorkspaces,
  PROBE_COMMAND,
  probePrerequisites,
  SNAPSHOT_COMMAND,
  workspaceToken,
} from "./repository-service";
import type { CanvasHost, WorkspaceCandidate } from "./types";

function hostWithRequest(request: (request: { path: string; method?: string; body?: unknown }) => Promise<unknown>): CanvasHost {
  return {
    apiVersion: "1",
    extension: { name: "wasm-repo-lens", version: "0.1.0" },
    backend: { id: "local", kind: "local" },
    agentServer: { request: request as CanvasHost["agentServer"]["request"] },
    registerPage: vi.fn(),
    navigate: vi.fn(),
  };
}

const workspace: WorkspaceCandidate = {
  name: "demo",
  path: "/workspace/demo",
  token: workspaceToken("/workspace/demo"),
};

describe("workspace discovery and validation", () => {
  it("lists validated direct and parent-directory workspaces", async () => {
    const calls: unknown[] = [];
    const host = hostWithRequest(async (request) => {
      calls.push(request);
      if (request.path === "/api/workspaces") {
        return {
          workspaceParents: [{ path: "/workspace" }, { path: "relative" }],
          workspaces: [{ path: "/direct/repo", name: "direct" }],
        } as never;
      }
      return { items: [
        { path: "/workspace/demo", name: "demo", is_dir: true },
        { path: "/workspace/../escape", name: "unsafe", is_dir: true },
        { path: "/workspace/file", name: "file", is_dir: false },
      ] } as never;
    });

    await expect(listWorkspaces(host)).resolves.toEqual([
      expect.objectContaining({ name: "demo", path: "/workspace/demo" }),
      expect.objectContaining({ name: "direct", path: "/direct/repo" }),
    ]);
    expect(calls).toContainEqual({ path: "/api/workspaces" });
    expect(calls).toContainEqual({ path: "/api/file/search_subdirs?path=%2Fworkspace" });
  });

  it.each(["", "/", "relative", "/a/../b", "/a//b", "/a\nb", "/a/./b"])("rejects unsafe workspace path %j", (path) => {
    expect(isValidWorkspacePath(path)).toBe(false);
  });

  it("surfaces workspace-list failures", async () => {
    const host = hostWithRequest(async () => { throw new Error("Agent Server unavailable"); });
    await expect(listWorkspaces(host)).rejects.toThrow("Agent Server unavailable");
  });
});

describe("controlled Agent Server commands", () => {
  it("uses the exact fixed probe request and parses missing prerequisites", async () => {
    const request = vi.fn(async () => ({
      exit_code: 0,
      stdout: "WASM_REPO_LENS_PROBE\t0\t1\t0\n",
      stderr: "",
    }));
    await expect(probePrerequisites(hostWithRequest(request), workspace)).resolves.toEqual({ git: true, rg: false, bash: true });
    expect(request).toHaveBeenCalledWith({
      path: "/api/bash/execute_bash_command",
      method: "POST",
      body: { command: PROBE_COMMAND, cwd: "/workspace/demo", timeout: 10 },
    });
  });

  it.skipIf(spawnSync("rg", ["--version"]).status !== 0)("collects files, source and history with a POSIX host shell", () => {
    const repo = mkdtempSync(join(tmpdir(), "repo-lens-protocol-"));
    const shell = existsSync("/bin/dash") ? "/bin/dash" : "/bin/sh";
    const path = "line\nbreak.rs";
    const source = "use serde::Serialize;\n";
    try {
      execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
      writeFileSync(join(repo, path), source);
      execFileSync("git", ["add", "."], { cwd: repo });
      execFileSync("git", ["-c", "user.name=Lens", "-c", "user.email=lens@example.org", "commit", "-qm", "Fixture"], { cwd: repo });
      expect(execFileSync(shell, ["-c", PROBE_COMMAND], { cwd: repo, encoding: "utf8" }).trim()).toBe("WASM_REPO_LENS_PROBE\t0\t0\t0");
      const records = execFileSync(shell, ["-c", SNAPSHOT_COMMAND], { cwd: repo, encoding: "utf8" }).trimEnd().split("\n");
      expect(records).toEqual([
        "V\t1", `B\t${btoa("main")}`, `F\t${btoa(path)}\t${source.length}`, `H\t${btoa(path)}`, `C\t${btoa(path)}\t${btoa(source)}`,
      ]);
    } finally {
      rmSync(repo, { recursive: true, force: true });
    }
  });

  it("uses the exact fixed snapshot request and does not put cwd in shell text", async () => {
    const request = vi.fn(async () => ({ exit_code: 0, stdout: "V\t1\n", stderr: "" }));
    await expect(gatherRepositorySnapshot(hostWithRequest(request), workspace)).resolves.toBe("V\t1\n");
    expect(SNAPSHOT_COMMAND).not.toContain(workspace.path);
    expect(SNAPSHOT_COMMAND).toContain("total+size > 300000");
    expect(SNAPSHOT_COMMAND).toContain("total+size > 150000");
    expect(SNAPSHOT_COMMAND).toContain("total+size > 350000");
    expect(SNAPSHOT_COMMAND).toContain("head -c 4096");
    expect(request).toHaveBeenCalledWith({
      path: "/api/bash/execute_bash_command",
      method: "POST",
      body: { command: SNAPSHOT_COMMAND, cwd: "/workspace/demo", timeout: 45 },
    });
  });

  it("rejects forged candidates, malformed probe output, command failures, and cancellation", async () => {
    const success = hostWithRequest(async () => ({ exit_code: 0, stdout: "unexpected", stderr: "" }) as never);
    await expect(probePrerequisites(success, { ...workspace, token: "forged" })).rejects.toThrow("path validation");
    await expect(probePrerequisites(success, workspace)).rejects.toThrow("unexpected response");

    const failed = hostWithRequest(async () => ({ exit_code: 7, stdout: "", stderr: "permission denied" }) as never);
    await expect(gatherRepositorySnapshot(failed, workspace)).rejects.toThrow("permission denied");

    const controller = new AbortController();
    controller.abort();
    await expect(probePrerequisites(success, workspace, controller.signal)).rejects.toMatchObject({ name: "AbortError" });
  });
});
