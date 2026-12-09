// @vitest-environment node
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DATA_SUBPATH, INSTALL_COMMAND, RESET_COMMAND, RUNTIME_VERSION, commandForPayload, importDatabase } from "./backend-service";
import type { AgentServerRequest, CanvasHost } from "./types";

function run(cwd: string, command: string): { ok: boolean; data?: Record<string, unknown>; error?: string } {
  const output = execFileSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" });
  const encoded = output.match(/^BACKEND_SQLITE_STUDIO\t([A-Za-z0-9+/=]+)$/m)?.[1];
  if (!encoded) throw new Error(`Missing wrapper envelope: ${output}`);
  return JSON.parse(Buffer.from(encoded, "base64").toString("utf8"));
}

describe("real Python SQLite wrapper", () => {
  it("installs, migrates, safely executes tricky SQL, persists history, and resets only its directory", () => {
    const home = mkdtempSync(join(tmpdir(), "backend-sqlite-studio-"));
    try {
      const installed = run(home, INSTALL_COMMAND);
      expect(installed.ok).toBe(true);
      expect(installed.data?.migrations).toEqual([expect.objectContaining({ id: "001-create-notes" })]);
      const sql = "INSERT INTO notes(title, body) VALUES ('beginner; guide', '$HOME is data'); SELECT title, body FROM notes;";
      const queried = run(home, commandForPayload({ action: "query", sql }));
      expect(queried.ok).toBe(true);
      expect(queried.data?.results).toEqual([expect.objectContaining({ values: [["beginner; guide", "$HOME is data"]] })]);
      const status = run(home, commandForPayload({ action: "status" }));
      expect(status.data?.history).toEqual([expect.objectContaining({ sql, status: "success" })]);
      expect(existsSync(join(home, DATA_SUBPATH, "studio.sqlite3"))).toBe(true);
      execFileSync("/bin/sh", ["-c", RESET_COMMAND], { cwd: home });
      expect(existsSync(join(home, DATA_SUBPATH))).toBe(false);
      expect(existsSync(home)).toBe(true);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("executes a trigger body as one statement and protects App metadata", () => {
    const home = mkdtempSync(join(tmpdir(), "backend-sqlite-studio-trigger-"));
    const query = (sql: string) => run(home, commandForPayload({ action: "query", sql }));
    try {
      expect(run(home, INSTALL_COMMAND).ok).toBe(true);
      const result = query(`
        CREATE TRIGGER note_insert AFTER INSERT ON notes BEGIN
          UPDATE notes SET body = 'trigger; ran' WHERE id = new.id;
          UPDATE notes SET title = upper(title) WHERE id = new.id;
        END;
        -- A semicolon ; in a comment does not finish a statement.
        INSERT INTO notes(title) VALUES ('hello');
        SELECT title, body FROM notes
      `);
      expect(result.data?.results).toEqual([expect.objectContaining({ values: [["HELLO", "trigger; ran"]] })]);
      expect(query("SELECT 'unfinished").error).toMatch(/incomplete/);
      expect(query("BEGIN;").error).toMatch(/boundary/);
      expect(query('SELECT * FROM "_backend_sqlite_studio_migrations"').ok).toBe(false);
      expect(query("SELECT '_backend_sqlite_studio_migrations'").ok).toBe(true);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("imports a multi-MiB upload and keeps the original database after a failed import", async () => {
    const home = mkdtempSync(join(tmpdir(), "backend-sqlite-studio-import-"));
    const app = join(home, DATA_SUBPATH);
    const request = async ({ path, body }: AgentServerRequest) => {
      if (path.startsWith("/api/file/upload?")) {
        const name = new URL(path, "http://agent-server").searchParams.get("path")!;
        const file = (body as FormData).get("file") as File;
        expect(name).toBe(join(app, file.name));
        writeFileSync(name, Buffer.from(await file.arrayBuffer()));
        return {};
      }
      expect(path).toBe("/api/bash/execute_bash_command");
      const { command, cwd } = body as { command: string; cwd: string };
      expect(command.length).toBeLessThan(1024);
      return { exit_code: 0, stdout: execFileSync("/bin/sh", ["-c", command], { cwd, encoding: "utf8" }) };
    };
    const host = { agentServer: { request } } as CanvasHost;
    try {
      expect(run(home, INSTALL_COMMAND).ok).toBe(true);
      const source = join(home, "source.sqlite3");
      execFileSync("python3", ["-c", "import sqlite3, sys; c = sqlite3.connect(sys.argv[1]); c.execute('CREATE TABLE files (payload BLOB)'); c.execute('INSERT INTO files VALUES (zeroblob(2097152))'); c.commit()", source]);
      const file = new File([new Uint8Array(readFileSync(source))], "database.sqlite3");
      const imported = await importDatabase(host, home, file);
      expect(imported.sizeBytes).toBeGreaterThan(2 * 1024 * 1024);
      expect(imported.history[0].sql).toBe("[database import]");
      await expect(importDatabase(host, home, new File(["invalid"], "bad.sqlite3"))).rejects.toThrow("valid SQLite file");
      const check = run(home, commandForPayload({ action: "query", sql: "SELECT length(payload) FROM files" }));
      expect(check.data?.results).toEqual([expect.objectContaining({ values: [[2097152]] })]);
      expect(readdirSync(app).filter((name) => name.startsWith(".import-"))).toEqual([]);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });

  it("returns a structured migration failure without writing outside the App directory", () => {
    const home = mkdtempSync(join(tmpdir(), "backend-sqlite-studio-bad-migration-"));
    try {
      const app = join(home, DATA_SUBPATH);
      execFileSync("python3", ["-c", "import pathlib, sqlite3, sys; p=pathlib.Path(sys.argv[1]); p.mkdir(parents=True); c=sqlite3.connect(p/'studio.sqlite3'); c.execute('CREATE TABLE _backend_sqlite_studio_migrations (wrong TEXT)'); c.commit()", app]);
      const result = run(home, INSTALL_COMMAND);
      expect(result.ok).toBe(false);
      expect(result.error).toMatch(/no such column: id/);
      expect(readFileSync(join(app, ".runtime-version"), "utf8")).toBe(RUNTIME_VERSION);
      expect(existsSync(join(home, "studio.sqlite3"))).toBe(false);
    } finally { rmSync(home, { recursive: true, force: true }); }
  });
});
