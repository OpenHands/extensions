import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  BRANCHES_COMMAND,
  DIFF_SUMMARY_COMMAND,
  fileDiffCommand,
  LOG_COMMAND,
  parseBranches,
  parseDiffStats,
  parseLog,
  parseStatus,
  STATUS_COMMAND,
} from "./git-service";

let repository = "";

function shell(command: string, cwd = repository): string {
  return execFileSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" });
}

beforeAll(() => {
  repository = mkdtempSync(join(tmpdir(), "git-cockpit-protocol-"));
  shell("git init -b main && git config user.name 'Cockpit Test' && git config user.email 'cockpit@example.com'");
  mkdirSync(join(repository, "web"));
  writeFileSync(join(repository, "web/literal[1].txt"), "one\n");
  writeFileSync(join(repository, "web/literal1.txt"), "two\n");
  writeFileSync(join(repository, "merge conflict.txt"), "base\n");
  writeFileSync(join(repository, "tracked.txt"), "first\n");
  writeFileSync(join(repository, "staged.txt"), "base\n");
  shell("git add . && git commit -m 'Initial flight' --quiet");
  shell("git switch -q -c topic");
  writeFileSync(join(repository, "merge conflict.txt"), "topic\n");
  shell("git commit -qam 'Topic edit' && git switch -q main");
  writeFileSync(join(repository, "merge conflict.txt"), "main\n");
  shell("git commit -qam 'Main edit'");
  expect(() => shell("git merge topic")).toThrow();
  writeFileSync(join(repository, "web/literal[1].txt"), "exact change\n");
  writeFileSync(join(repository, "web/literal1.txt"), "other change\n");
  writeFileSync(join(repository, "tracked.txt"), "changed\n");
  writeFileSync(join(repository, "staged.txt"), "staged change\n");
  writeFileSync(join(repository, "untracked.txt"), "new\n");
  shell("git add staged.txt");
});

afterAll(() => {
  if (repository.includes("git-cockpit-protocol-")) rmSync(repository, { recursive: true, force: true });
});

describe("real Git protocol compatibility", () => {
  it("reports an unmerged file and its index/worktree status", () => {
    expect(parseStatus(shell(STATUS_COMMAND)).files).toContainEqual({
      path: "merge conflict.txt", index: "U", worktree: "U", kind: "conflicted",
    });
  });

  it("loads repository-wide stats and literal root-relative patches from a nested workspace", () => {
    const workspace = join(repository, "web");
    const stats = parseDiffStats(shell(DIFF_SUMMARY_COMMAND, workspace));
    expect(stats).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "tracked.txt", additions: 1, deletions: 1, staged: false }),
      expect.objectContaining({ path: "staged.txt", additions: 1, deletions: 1, staged: true }),
    ]));
    expect(shell(fileDiffCommand("staged.txt"), workspace)).toContain("+staged change");
    const patch = shell(fileDiffCommand("web/literal[1].txt"), workspace);
    expect(patch).toContain("+exact change");
    expect(patch).not.toContain("+other change");
  });

  it("parses actual status, refs, log, and numstat output", () => {
    const status = parseStatus(shell(STATUS_COMMAND));
    const branches = parseBranches(shell(BRANCHES_COMMAND));
    const commits = parseLog(shell(LOG_COMMAND));
    const stats = parseDiffStats(shell(DIFF_SUMMARY_COMMAND));

    expect(status.branch).toBe("main");
    expect(status.files.map((file) => file.path)).toEqual(expect.arrayContaining(["tracked.txt", "staged.txt", "untracked.txt"]));
    expect(branches).toContainEqual(expect.objectContaining({ name: "main", current: true }));
    expect(commits[0]).toMatchObject({ author: "Cockpit Test", subject: "Main edit" });
    expect(stats).toEqual(expect.arrayContaining([
      expect.objectContaining({ path: "tracked.txt", staged: false }),
      expect.objectContaining({ path: "staged.txt", staged: true }),
    ]));
  });
});
