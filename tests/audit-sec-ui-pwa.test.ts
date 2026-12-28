import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import ts from "typescript";
import { afterAll, describe, expect, it } from "vitest";

const REPO_ROOT = path.resolve(__dirname, "..");

function readRepoFile(relPath: string): string {
  return fs.readFileSync(path.join(REPO_ROOT, relPath), "utf8");
}

function listSqlMigrations(): string[] {
  const migDir = path.join(REPO_ROOT, "supabase", "migrations");
  return fs
    .readdirSync(migDir)
    .filter((f) => f.endsWith(".sql"))
    .sort((a, b) => a.localeCompare(b));
}

// ---------------------------------------------------------------------------
// SQL / Schema Analyzer Helpers (for C1, H1, H2, H4, H5, M7, M20)
// ---------------------------------------------------------------------------

function stripSqlComments(sql: string): string {
  // Remove /* ... */ block comments and -- ... line comments
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/--[^\r\n]*/g, " ");
}

function normalizeTableName(raw: string): string {
  return raw.replace(/"/g, "").replace(/^public\./i, "").trim().toLowerCase();
}

function splitTopLevelSqlStatements(sql: string): string[] {
  const statements: string[] = [];
  let current = "";
  let inSingleQuote = false;
  let dollarTag: string | null = null;
  let i = 0;

  while (i < sql.length) {
    if (inSingleQuote) {
      if (sql[i] === "'" && sql[i + 1] === "'") {
        current += "''";
        i += 2;
        continue;
      }
      if (sql[i] === "'") {
        inSingleQuote = false;
      }
      current += sql[i];
      i++;
      continue;
    }

    if (dollarTag !== null) {
      if (sql.startsWith(dollarTag, i)) {
        current += dollarTag;
        i += dollarTag.length;
        dollarTag = null;
        continue;
      }
      current += sql[i];
      i++;
      continue;
    }

    if (sql[i] === "'") {
      inSingleQuote = true;
      current += sql[i];
      i++;
      continue;
    }

    if (sql[i] === "$") {
      const m = sql.slice(i).match(/^\$[A-Za-z0-9_]*\$/);
      if (m) {
        dollarTag = m[0];
        current += dollarTag;
        i += dollarTag.length;
        continue;
      }
    }

    if (sql[i] === ";") {
      const trimmed = current.trim();
      if (trimmed) statements.push(trimmed);
      current = "";
      i++;
      continue;
    }

    current += sql[i];
    i++;
  }

  const tail = current.trim();
  if (tail) statements.push(tail);
  return statements;
}

function expandDoBlocks(sql: string): string[] {
  const cleaned = stripSqlComments(sql);
  const topStatements = splitTopLevelSqlStatements(cleaned);
  const expanded: string[] = [];

  for (const stmt of topStatements) {
    if (/^do\s+\$\$/i.test(stmt)) {
      const bodyMatch = stmt.match(/^do\s+\$\$([\s\S]*)\$\$$/i);
      const body = bodyMatch ? bodyMatch[1] ?? "" : stmt;

      // Expand `foreach tbl in array array[ ... ] loop ... end loop;`
      const foreachMatch = body.match(
        /foreach\s+(\w+)\s+in\s+array\s+array\s*\[([\s\S]*?)\]\s+loop([\s\S]*?)end\s+loop/i
      );
      if (foreachMatch) {
        const varName = foreachMatch[1]!.toLowerCase();
        const itemsRaw = foreachMatch[2]!;
        const loopBody = foreachMatch[3]!;
        const items = Array.from(itemsRaw.matchAll(/'([^']+)'/g)).map((m) =>
          m[1]!.trim()
        );

        for (const item of items) {
          // Resolve `if var = '...' then ... elsif ... else ... end if;` inside loopBody
          let activeLoop = loopBody;
          const ifBlockRegex =
            /if\s+([\s\S]*?)\s+then([\s\S]*?)(?:end\s+if\s*;)/gi;
          activeLoop = activeLoop.replace(ifBlockRegex, (fullIf) => {
            const branches: Array<{ cond: string | null; code: string }> = [];
            const parts = fullIf
              .replace(/\bend\s+if\s*;?\s*$/i, "")
              .split(/\b(if|elsif|else)\b/i);
            let idx = 1;
            while (idx < parts.length) {
              const kw = parts[idx]!.toLowerCase();
              const rest = parts[idx + 1] ?? "";
              if (kw === "else") {
                branches.push({ cond: null, code: rest });
              } else {
                const thenIdx = rest.search(/\bthen\b/i);
                if (thenIdx !== -1) {
                  branches.push({
                    cond: rest.slice(0, thenIdx).trim(),
                    code: rest.slice(thenIdx + 4),
                  });
                }
              }
              idx += 2;
            }

            for (const br of branches) {
              if (br.cond === null) return br.code;
              const eqMatch = br.cond.match(
                new RegExp(`^${varName}\\s*=\\s*'([^']+)'$`, "i")
              );
              if (eqMatch && eqMatch[1] === item) return br.code;
              const inMatch = br.cond.match(
                new RegExp(`^${varName}\\s+in\\s*\\(([^)]+)\\)$`, "i")
              );
              if (inMatch) {
                const set = Array.from(inMatch[1]!.matchAll(/'([^']+)'/g)).map(
                  (m) => m[1]
                );
                if (set.includes(item)) return br.code;
              }
            }
            return "";
          });

          // Extract execute format('...', ...) calls
          for (const execMatch of activeLoop.matchAll(
            /execute\s+format\s*\(\s*'((?:''|[^'])*)'/gi
          )) {
            const template = execMatch[1]!.replace(/''/g, "'");
            const materialized = template.replace(/%I/g, item);
            expanded.push(...splitTopLevelSqlStatements(materialized));
          }
        }
        continue;
      }

      // Also extract statements inside conditional `do $$ begin if ... then ... end if; end $$;`
      for (const subStmt of splitTopLevelSqlStatements(body)) {
        if (/^(create|alter|grant|revoke|drop)\b/i.test(subStmt)) {
          expanded.push(subStmt);
        } else {
          // Search inner create/alter/grant/revoke statements after `then`
          const inner = subStmt.replace(/^[\s\S]*?\bthen\b/i, "");
          for (const s of splitTopLevelSqlStatements(inner)) {
            if (/^(create|alter|grant|revoke|drop)\b/i.test(s)) {
              expanded.push(s);
            }
          }
        }
      }
      continue;
    }

    expanded.push(stmt);
  }

  return expanded;
}

interface SqlSchemaState {
  tablesCreated: Set<string>;
  privateUsageGrantedToAuthenticated: boolean;
  functionExecuteRevokedFromAuthenticated: Map<string, boolean>;
  tableDeleteGrantedToAuthenticated: Map<string, boolean>;
  activeNonAdminForAllPolicies: Map<string, Set<string>>;
  policiesByTable: Map<
    string,
    Array<{ name: string; cmd: string; usingExpr: string; withCheckExpr: string; raw: string }>
  >;
  foreignKeys: Map<string, { refTable: string; onDelete: string }>;
  tableChecks: Map<string, string[]>;
  functions: Map<string, string>;
  rawAllStatements: string[];
}

function splitCreateTableDefs(colsBlock: string): string[] {
  const parts: string[] = [];
  let cur = "";
  let depth = 0;
  let inSingle = false;
  for (let i = 0; i < colsBlock.length; i++) {
    const ch = colsBlock[i]!;
    if (inSingle) {
      if (ch === "'" && colsBlock[i + 1] === "'") {
        cur += "''";
        i++;
        continue;
      }
      if (ch === "'") inSingle = false;
      cur += ch;
      continue;
    }
    if (ch === "'") {
      inSingle = true;
      cur += ch;
      continue;
    }
    if (ch === "(") depth++;
    else if (ch === ")") depth--;
    else if (ch === "," && depth === 0) {
      if (cur.trim()) parts.push(cur.trim());
      cur = "";
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts;
}

function analyzeSqlSources(sqlSources: string[]): SqlSchemaState {
  const state: SqlSchemaState = {
    tablesCreated: new Set(),
    privateUsageGrantedToAuthenticated: false,
    functionExecuteRevokedFromAuthenticated: new Map(),
    tableDeleteGrantedToAuthenticated: new Map(),
    activeNonAdminForAllPolicies: new Map(),
    policiesByTable: new Map(),
    foreignKeys: new Map(),
    tableChecks: new Map(),
    functions: new Map(),
    rawAllStatements: [],
  };

  for (const src of sqlSources) {
    const stmts = expandDoBlocks(src);
    for (const stmt of stmts) {
      state.rawAllStatements.push(stmt);
      const compact = stmt.replace(/\s+/g, " ").trim();

      // Schema grants/revokes
      if (/^revoke\s+all\s+on\s+schema\s+private\s+from\b/i.test(compact)) {
        if (/\bauthenticated\b/i.test(compact)) {
          state.privateUsageGrantedToAuthenticated = false;
        }
      }
      if (
        /^grant\s+(?:usage|all(?:\s+privileges)?)\s+on\s+schema\s+private\s+to\b/i.test(
          compact
        )
      ) {
        if (/\bauthenticated\b/i.test(compact)) {
          state.privateUsageGrantedToAuthenticated = true;
        }
      }

      // Function definitions
      const fnMatch = stmt.match(
        /^create\s+(?:or\s+replace\s+)?function\s+([a-z0-9_."]+)\s*\(/i
      );
      if (fnMatch) {
        const fnName = fnMatch[1]!.replace(/"/g, "").toLowerCase();
        state.functions.set(fnName, stmt);
        if (!state.functionExecuteRevokedFromAuthenticated.has(fnName)) {
          state.functionExecuteRevokedFromAuthenticated.set(fnName, false);
        }
      }

      // Function execute revoke/grant
      const revFnMatch = compact.match(
        /^revoke\s+(?:all|execute)\s+on\s+function\s+([a-z0-9_."]+)\s*\([^)]*\)\s+from\s+(.+)$/i
      );
      if (revFnMatch) {
        const fnName = revFnMatch[1]!.replace(/"/g, "").toLowerCase();
        const targets = revFnMatch[2]!.toLowerCase();
        if (targets.includes("authenticated")) {
          state.functionExecuteRevokedFromAuthenticated.set(fnName, true);
        }
      }
      const grantFnMatch = compact.match(
        /^grant\s+(?:all|execute)\s+on\s+function\s+([a-z0-9_."]+)\s*\([^)]*\)\s+to\s+(.+)$/i
      );
      if (grantFnMatch) {
        const fnName = grantFnMatch[1]!.replace(/"/g, "").toLowerCase();
        const targets = grantFnMatch[2]!.toLowerCase();
        if (targets.includes("authenticated")) {
          state.functionExecuteRevokedFromAuthenticated.set(fnName, false);
        }
      }

      // Table grants/revokes
      const grantTblMatch = compact.match(
        /^grant\s+(.+?)\s+on\s+(?:table\s+)?([a-z0-9_.",\s]+?)\s+to\s+(.+)$/i
      );
      if (
        grantTblMatch &&
        !/\bon\s+(?:schema|function|database|sequence)\b/i.test(compact)
      ) {
        const privs = grantTblMatch[1]!.toLowerCase();
        const tables = grantTblMatch[2]!.split(",").map(normalizeTableName);
        const targets = grantTblMatch[3]!.toLowerCase();
        if (
          targets.includes("authenticated") &&
          (/\bdelete\b/.test(privs) || /\ball\b/.test(privs))
        ) {
          for (const t of tables) {
            state.tableDeleteGrantedToAuthenticated.set(t, true);
          }
        }
      }

      const revTblMatch = compact.match(
        /^revoke\s+(.+?)\s+on\s+(?:table\s+)?([a-z0-9_.",\s]+?)\s+from\s+(.+)$/i
      );
      if (
        revTblMatch &&
        !/\bon\s+(?:schema|function|database|sequence)\b/i.test(compact)
      ) {
        const privs = revTblMatch[1]!.toLowerCase();
        const tables = revTblMatch[2]!.split(",").map(normalizeTableName);
        const targets = revTblMatch[3]!.toLowerCase();
        if (
          targets.includes("authenticated") &&
          (/\bdelete\b/.test(privs) || /\ball\b/.test(privs))
        ) {
          for (const t of tables) {
            state.tableDeleteGrantedToAuthenticated.set(t, false);
          }
        }
      }

      // Policies
      const dropPolMatch = compact.match(
        /^drop\s+policy\s+(?:if\s+exists\s+)?(?:"([^"]+)"|(\S+))\s+on\s+([a-z0-9_."]+)/i
      );
      if (dropPolMatch) {
        const polName = (dropPolMatch[1] ?? dropPolMatch[2] ?? "").toLowerCase();
        const tbl = normalizeTableName(dropPolMatch[3]!);
        state.activeNonAdminForAllPolicies.get(tbl)?.delete(polName);
        const list = state.policiesByTable.get(tbl);
        if (list) {
          state.policiesByTable.set(
            tbl,
            list.filter((p) => p.name !== polName)
          );
        }
      }

      const createPolMatch = compact.match(
        /^create\s+policy\s+(?:"([^"]+)"|(\S+))\s+on\s+([a-z0-9_."]+)\s+(.*)$/i
      );
      if (createPolMatch) {
        const polName = (
          createPolMatch[1] ??
          createPolMatch[2] ??
          ""
        ).toLowerCase();
        const tbl = normalizeTableName(createPolMatch[3]!);
        const rest = createPolMatch[4]!;
        const cmdMatch = rest.match(
          /\bfor\s+(all|select|insert|update|delete)\b/i
        );
        const cmd = (cmdMatch?.[1] ?? "all").toLowerCase();
        const usingMatch = rest.match(
          /\busing\s*\(([\s\S]*?)\)(?:\s+with\s+check|$)/i
        );
        const withCheckMatch = rest.match(/\bwith\s+check\s*\(([\s\S]*)\)$/i);
        const usingExpr = usingMatch?.[1] ?? "";
        const withCheckExpr = withCheckMatch?.[1] ?? "";

        const list = state.policiesByTable.get(tbl) ?? [];
        list.push({
          name: polName,
          cmd,
          usingExpr,
          withCheckExpr,
          raw: rest,
        });
        state.policiesByTable.set(tbl, list);

        if (cmd === "all") {
          const isAdminOnly =
            /\bis_admin_faculty\s*\(\s*\)/i.test(rest) &&
            !/\bis_active_faculty\s*\(\s*\)/i.test(rest);
          const toAuthenticated = /\bto\s+authenticated\b/i.test(rest) || !/\bto\s+/i.test(rest);
          if (toAuthenticated && !isAdminOnly) {
            const set =
              state.activeNonAdminForAllPolicies.get(tbl) ?? new Set<string>();
            set.add(polName);
            state.activeNonAdminForAllPolicies.set(tbl, set);
          }
        }
      }

      // CREATE TABLE
      const createTblMatch = stmt.match(
        /^create\s+table\s+(?:if\s+not\s+exists\s+)?([a-z0-9_."]+)\s*\(([\s\S]*)\)$/i
      );
      if (createTblMatch) {
        const tbl = normalizeTableName(createTblMatch[1]!);
        state.tablesCreated.add(tbl);
        const defs = splitCreateTableDefs(createTblMatch[2]!);
        for (const def of defs) {
          const fkInline = def.match(
            /^"?([a-z0-9_]+)"?\s+[\s\S]*?\breferences\s+([a-z0-9_."]+)\s*\([^)]+\)(?:\s+on\s+delete\s+(cascade|restrict|no\s+action|set\s+null|set\s+default))?/i
          );
          if (fkInline && !/^(constraint|foreign)\b/i.test(def.trim())) {
            const col = fkInline[1]!.toLowerCase();
            const refTbl = normalizeTableName(fkInline[2]!);
            const onDel = (fkInline[3] ?? "no action").toLowerCase().replace(/\s+/g, " ");
            state.foreignKeys.set(`${tbl}.${col}`, {
              refTable: refTbl,
              onDelete: onDel,
            });
          }

          const fkTblLevel = def.match(
            /(?:constraint\s+\S+\s+)?foreign\s+key\s*\(\s*"?([a-z0-9_]+)"?\s*\)\s+references\s+([a-z0-9_."]+)\s*\([^)]+\)(?:\s+on\s+delete\s+(cascade|restrict|no\s+action|set\s+null|set\s+default))?/i
          );
          if (fkTblLevel) {
            const col = fkTblLevel[1]!.toLowerCase();
            const refTbl = normalizeTableName(fkTblLevel[2]!);
            const onDel = (fkTblLevel[3] ?? "no action").toLowerCase().replace(/\s+/g, " ");
            state.foreignKeys.set(`${tbl}.${col}`, {
              refTable: refTbl,
              onDelete: onDel,
            });
          }

          if (/\bcheck\s*\(/i.test(def)) {
            const checks = state.tableChecks.get(tbl) ?? [];
            checks.push(def);
            state.tableChecks.set(tbl, checks);
          }
        }
      }

      // ALTER TABLE (FKs + CHECKs)
      const alterTblMatch = compact.match(
        /^alter\s+table\s+(?:if\s+exists\s+)?([a-z0-9_."]+)\s+([\s\S]+)$/i
      );
      if (alterTblMatch) {
        const tbl = normalizeTableName(alterTblMatch[1]!);
        const body = alterTblMatch[2]!;
        for (const m of body.matchAll(
          /foreign\s+key\s*\(\s*"?([a-z0-9_]+)"?\s*\)\s+references\s+([a-z0-9_."]+)\s*\([^)]+\)(?:\s+on\s+delete\s+(cascade|restrict|no\s+action|set\s+null|set\s+default))?/gi
        )) {
          const col = m[1]!.toLowerCase();
          const refTbl = normalizeTableName(m[2]!);
          const onDel = (m[3] ?? "no action").toLowerCase().replace(/\s+/g, " ");
          state.foreignKeys.set(`${tbl}.${col}`, {
            refTable: refTbl,
            onDelete: onDel,
          });
        }
        if (/\badd\s+(?:constraint\s+\S+\s+)?check\s*\(/i.test(body)) {
          const checks = state.tableChecks.get(tbl) ?? [];
          checks.push(body);
          state.tableChecks.set(tbl, checks);
        }
      }
    }
  }

  return state;
}

// ---------------------------------------------------------------------------
// WCAG 2.1 Color Luminance & CSS Token Parser (for H16)
// ---------------------------------------------------------------------------

function parseHexColor(hex: string): [number, number, number] {
  const clean = hex.trim().replace(/^#/, "");
  const full =
    clean.length === 3
      ? clean
          .split("")
          .map((c) => c + c)
          .join("")
      : clean;
  if (!/^[0-9a-f]{6}$/i.test(full)) {
    throw new Error(`Invalid hex color: ${hex}`);
  }
  return [
    parseInt(full.slice(0, 2), 16),
    parseInt(full.slice(2, 4), 16),
    parseInt(full.slice(4, 6), 16),
  ];
}

function relativeLuminance(hex: string): number {
  const [r8, g8, b8] = parseHexColor(hex);
  const toLinear = (v: number) => {
    const s = v / 255;
    return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
  };
  return 0.2126 * toLinear(r8) + 0.7152 * toLinear(g8) + 0.0722 * toLinear(b8);
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

function resolveCssTokens(css: string): {
  vars: Map<string, string>;
  resolveValue: (raw: string) => string;
} {
  const vars = new Map<string, string>();
  const rootMatch = css.match(/:root\s*\{([\s\S]*?)\}/);
  if (rootMatch) {
    for (const m of rootMatch[1]!.matchAll(/(--[a-z0-9-]+)\s*:\s*([^;]+);/gi)) {
      vars.set(m[1]!.toLowerCase(), m[2]!.trim());
    }
  }
  const resolveValue = (raw: string, depth = 0): string => {
    if (depth > 8) return raw.trim();
    const varCall = raw.trim().match(/^var\(\s*(--[a-z0-9-]+)\s*\)$/i);
    if (varCall) {
      const target = vars.get(varCall[1]!.toLowerCase());
      if (target) return resolveValue(target, depth + 1);
    }
    return raw.trim();
  };
  return { vars, resolveValue };
}

// ---------------------------------------------------------------------------
// Section 1: Supabase Schema, Migrations, Edge Function & CI/Headers Invariants
// ---------------------------------------------------------------------------

describe("Supabase Schema, Migrations, Edge Function & CI/Headers Invariants", () => {
  const schemaSql = readRepoFile("supabase/schema.sql");
  const migrationFiles = listSqlMigrations();
  const migrationSqls = migrationFiles.map((f) =>
    readRepoFile(path.join("supabase", "migrations", f))
  );

  const schemaState = analyzeSqlSources([schemaSql]);
  const cumulativeMigrationState = analyzeSqlSources(migrationSqls);

  const PROTECTED_TABLES = [
    "semesters",
    "classes",
    "periods",
    "students",
    "subjects",
    "attendance_sessions",
    "attendance_records",
  ];

  const CRITICAL_HISTORICAL_FKS: Array<{
    key: string;
    refTable: string;
  }> = [
    { key: "classes.semester_id", refTable: "semesters" },
    { key: "subjects.semester_id", refTable: "semesters" },
    { key: "subjects.class_id", refTable: "classes" },
    { key: "students.class_id", refTable: "classes" },
    { key: "attendance_sessions.semester_id", refTable: "semesters" },
    { key: "attendance_sessions.class_id", refTable: "classes" },
    { key: "attendance_sessions.subject_id", refTable: "subjects" },
    { key: "attendance_sessions.period_id", refTable: "periods" },
    { key: "attendance_records.session_id", refTable: "attendance_sessions" },
    { key: "attendance_records.student_id", refTable: "students" },
  ];

  it("C1: schema.sql and cumulative migrations must NOT grant DELETE or unrestricted `for all` policies on protected domain tables and must use ON DELETE RESTRICT on historical FKs", () => {
    for (const [label, state] of [
      ["schema.sql", schemaState],
      ["cumulative migrations", cumulativeMigrationState],
    ] as const) {
      for (const tbl of PROTECTED_TABLES) {
        expect(
          state.tablesCreated.has(tbl),
          `${label}: expected table "${tbl}" to be created`
        ).toBe(true);
        expect(
          state.tableDeleteGrantedToAuthenticated.get(tbl),
          `${label}: authenticated must NOT have DELETE privilege on "${tbl}"`
        ).not.toBe(true);
        const nonAdminAll = state.activeNonAdminForAllPolicies.get(tbl);
        expect(
          nonAdminAll ? Array.from(nonAdminAll) : [],
          `${label}: "${tbl}" must NOT have unrestricted non-admin FOR ALL RLS policies`
        ).toEqual([]);
      }

      for (const fk of CRITICAL_HISTORICAL_FKS) {
        const entry = state.foreignKeys.get(fk.key);
        expect(
          entry?.refTable,
          `${label}: expected FK ${fk.key} -> ${fk.refTable}`
        ).toBe(fk.refTable);
        expect(
          entry?.onDelete,
          `${label}: FK ${fk.key} must use ON DELETE RESTRICT`
        ).toBe("restrict");
      }
    }
  });

  it("H2: schema.sql grants USAGE on schema private to authenticated and revokes EXECUTE on trigger functions from authenticated", () => {
    expect(schemaState.privateUsageGrantedToAuthenticated).toBe(true);
    expect(cumulativeMigrationState.privateUsageGrantedToAuthenticated).toBe(
      true
    );

    const triggerFns = [
      "private.guard_faculty_profile_privileges",
      "private.guard_faculty_profile_delete",
      "private.handle_new_faculty_user",
      "private.set_server_updated_at",
      "private.guard_subject_creator",
    ];
    for (const fn of triggerFns) {
      expect(
        schemaState.functionExecuteRevokedFromAuthenticated.get(fn),
        `schema.sql must revoke EXECUTE on trigger function ${fn} from authenticated`
      ).toBe(true);
    }
  });

  it("H5: both admin-guard triggers acquire pg_advisory_xact_lock before counting remaining active admins", () => {
    for (const [label, state] of [
      ["schema.sql", schemaState],
      ["cumulative migrations", cumulativeMigrationState],
    ] as const) {
      const privGuard = state.functions.get(
        "private.guard_faculty_profile_privileges"
      );
      const delGuard = state.functions.get(
        "private.guard_faculty_profile_delete"
      );
      expect(
        privGuard,
        `${label}: missing private.guard_faculty_profile_privileges`
      ).toBeTruthy();
      expect(
        delGuard,
        `${label}: missing private.guard_faculty_profile_delete`
      ).toBeTruthy();
      expect(
        /pg_advisory_xact_lock\s*\(/i.test(privGuard ?? ""),
        `${label}: guard_faculty_profile_privileges must call pg_advisory_xact_lock`
      ).toBe(true);
      expect(
        /pg_advisory_xact_lock\s*\(/i.test(delGuard ?? ""),
        `${label}: guard_faculty_profile_delete must call pg_advisory_xact_lock`
      ).toBe(true);
    }
  });

  it("M7: faculty_profiles locks email and display_name against non-admin self-spoofing", () => {
    for (const [label, state] of [
      ["schema.sql", schemaState],
      ["cumulative migrations", cumulativeMigrationState],
    ] as const) {
      const privGuard =
        state.functions.get("private.guard_faculty_profile_privileges") ?? "";
      const unchangedFn =
        state.functions.get("private.unchanged_faculty_privileges_v2") ?? "";
      const selfPolicies = (
        state.policiesByTable.get("faculty_profiles") ?? []
      )
        .filter((p) => p.cmd === "update" && p.name.includes("self"))
        .map((p) => p.raw)
        .join(" ");
      const combined = `${privGuard}\n${unchangedFn}\n${selfPolicies}`;

      expect(
        /\bemail\b/i.test(combined) &&
          /(?:distinct\s+from|fp\.email\s*=|old\.email)/i.test(combined),
        `${label}: non-admin self-update must prevent modifying email`
      ).toBe(true);
      expect(
        /\bdisplay_name\b/i.test(combined) &&
          /(?:distinct\s+from|fp\.display_name\s*=|old\.display_name)/i.test(
            combined
          ),
        `${label}: non-admin self-update must prevent modifying display_name`
      ).toBe(true);
    }
  });

  it("M20: locked_months enforces a YYYY-MM CHECK constraint on month", () => {
    for (const [label, state] of [
      ["schema.sql", schemaState],
      ["cumulative migrations", cumulativeMigrationState],
    ] as const) {
      const checks = (state.tableChecks.get("locked_months") ?? []).join("\n");
      expect(
        /\bmonth\b/i.test(checks) &&
          /(?:~|\bsimilar\s+to\b)/i.test(checks) &&
          /(?:\\d\{4\}|\[0-9\]\{4\}|[0-9]{4})/.test(checks),
        `${label}: locked_months must have a YYYY-MM regex CHECK constraint on month`
      ).toBe(true);
    }
  });

  it("H1: schema.sql and cumulative migrations enforce server-side month-lock and role/department isolation checks", () => {
    for (const [label, state] of [
      ["schema.sql", schemaState],
      ["cumulative migrations", cumulativeMigrationState],
    ] as const) {
      const allSql = state.rawAllStatements.join("\n");
      const lockPolicies = state.policiesByTable.get("locked_months") ?? [];
      const lockPolicyAllowsAnyFacultyAll = lockPolicies.some(
        (p) =>
          p.cmd === "all" &&
          /\bis_active_faculty\s*\(/i.test(p.raw) &&
          !/\bis_hod_or_admin_faculty\s*\(/i.test(p.raw)
      );
      const hasLockGuardTrigger = Array.from(state.functions.values()).some(
        (fn) =>
          /locked_months/i.test(fn) &&
          /(is_hod_or_admin|is_admin|locked_by_user_id|auth\.uid)/i.test(fn)
      );
      expect(
        !lockPolicyAllowsAnyFacultyAll || hasLockGuardTrigger,
        `${label}: locked_months cannot allow unrestricted FOR ALL mutations by any active faculty`
      ).toBe(true);

      // Server-side month-lock check when mutating attendance_sessions / attendance_records
      const hasAttendanceLockCheck = Array.from(state.functions.values()).some(
        (fn) =>
          /locked_months/i.test(fn) &&
          /(is_locked|month\s*=|to_char\()/i.test(fn) &&
          /(attendance|locked|raise\s+exception)/i.test(fn)
      );
      const attendancePoliciesHaveLockCheck = [
        ...(state.policiesByTable.get("attendance_sessions") ?? []),
        ...(state.policiesByTable.get("attendance_records") ?? []),
      ].some((p) => /locked_months/i.test(p.raw));
      expect(
        hasAttendanceLockCheck || attendancePoliciesHaveLockCheck,
        `${label}: must enforce locked_months guard server-side on attendance writes`
      ).toBe(true);

      // Department/role isolation in delete_archived_student_permanently or subjects RLS
      const deleteStuFn =
        state.functions.get("public.delete_archived_student_permanently") ?? "";
      const hasDeptOrRoleGuard =
        /\bdepartment_name\b/i.test(deleteStuFn) ||
        /private\.is_admin_faculty\s*\(\)/i.test(
          (state.policiesByTable.get("subjects") ?? [])
            .map((p) => p.raw)
            .join(" ")
        ) ||
        /private\.can_/i.test(allSql);
      expect(
        hasDeptOrRoleGuard,
        `${label}: must enforce role/department isolation beyond blanket is_active_faculty / unrestricted HOD`
      ).toBe(true);
    }
  });

  it("H4: cumulative supabase/migrations/ include baseline schema, keepalive, departments, faculty_profiles_update_admin, and subject_permanent_delete", () => {
    expect(cumulativeMigrationState.tablesCreated.has("faculty_profiles")).toBe(
      true
    );
    expect(cumulativeMigrationState.tablesCreated.has("departments")).toBe(true);
    expect(
      cumulativeMigrationState.functions.has("public.keepalive"),
      "Cumulative migrations must define public.keepalive()"
    ).toBe(true);
    expect(
      (cumulativeMigrationState.policiesByTable.get("faculty_profiles") ?? []).some(
        (p) => p.name === "faculty_profiles_update_admin"
      ),
      "Cumulative migrations must define faculty_profiles_update_admin policy"
    ).toBe(true);
    expect(
      cumulativeMigrationState.functions.has(
        "public.delete_archived_subject_permanently"
      ),
      "Cumulative migrations must define public.delete_archived_subject_permanently"
    ).toBe(true);
  });

  it("M14a: admin-delete-faculty/index.ts pins @supabase/supabase-js and restricts CORS (no wildcard *)", () => {
    const edgeSrc = readRepoFile(
      "supabase/functions/admin-delete-faculty/index.ts"
    );

    // Pinned package version (not floating @2)
    expect(edgeSrc).toMatch(/npm:@supabase\/supabase-js@2\.\d+\.\d+/);

    // No wildcard CORS header
    expect(edgeSrc).not.toMatch(
      /["']Access-Control-Allow-Origin["']\s*:\s*["']\*["']/
    );
  });

  it("M14b: admin-delete-faculty/index.ts handler blocks untrusted CORS, maps 404/409, and sanitizes 500s", async () => {
    const edgeSrc = readRepoFile(
      "supabase/functions/admin-delete-faculty/index.ts"
    );

    // Transpile & execute actual Deno.serve handler in Node
    const transpiled = ts.transpileModule(edgeSrc, {
      compilerOptions: {
        module: ts.ModuleKind.CommonJS,
        target: ts.ScriptTarget.ES2022,
        esModuleInterop: true,
      },
    }).outputText;

    let capturedHandler: ((req: Request) => Promise<Response>) | null = null;
    type MockDbBehavior = {
      targetProfile: Record<string, unknown> | null;
      deleteError: { message: string; status?: number } | null;
      targetErr?: { message: string } | null;
    };
    const dbBehavior: MockDbBehavior = {
      targetProfile: null,
      deleteError: null,
      targetErr: null,
    };

    const ADMIN_ID = "11111111-1111-4111-8111-111111111111";
    const TARGET_ID = "22222222-2222-4222-8222-222222222222";

    const mockCreateClient = (_url: string, key: string) => {
      if (key === "pub-key") {
        return {
          auth: {
            getUser: async () => ({
              data: { user: { id: ADMIN_ID } },
              error: null,
            }),
          },
        };
      }
      return {
        from: () => ({
          select: (_cols: string, opts?: { count?: string; head?: boolean }) => {
            const filters: Record<string, unknown> = {};
            const chain = {
              eq(k: string, v: unknown) {
                filters[k] = v;
                return chain;
              },
              neq() {
                return chain;
              },
              maybeSingle: async () => {
                if (filters.id === ADMIN_ID) {
                  return {
                    data: {
                      id: ADMIN_ID,
                      role: "admin",
                      is_active: true,
                      account_status: "approved",
                    },
                    error: null,
                  };
                }
                if (dbBehavior.targetErr) {
                  return { data: null, error: dbBehavior.targetErr };
                }
                return { data: dbBehavior.targetProfile, error: null };
              },
              then(
                onFulfilled: (v: { count: number; error: null }) => unknown
              ) {
                return Promise.resolve({
                  count: opts?.count ? 1 : 0,
                  error: null,
                }).then(onFulfilled);
              },
            };
            return chain;
          },
        }),
        auth: {
          admin: {
            getUserById: async () => ({
              data: {
                user: dbBehavior.targetProfile ? { id: TARGET_ID } : null,
              },
              error: dbBehavior.targetProfile
                ? null
                : { message: "User not found", status: 404 },
            }),
            deleteUser: async () => ({
              error: dbBehavior.deleteError,
            }),
          },
        },
      };
    };

    const fakeEnv = new Map<string, string>([
      ["SUPABASE_URL", "https://example.supabase.co"],
      ["SUPABASE_ANON_KEY", "pub-key"],
      ["SUPABASE_SERVICE_ROLE_KEY", "sec-key"],
      ["ALLOWED_ORIGINS", "https://mt-tiyi-college-attendance.pages.dev"],
    ]);
    const mockDeno = {
      env: { get: (k: string) => fakeEnv.get(k) },
      serve: (fn: (req: Request) => Promise<Response>) => {
        capturedHandler = fn;
      },
    };
    const customRequire = (id: string) => {
      if (id.startsWith("npm:@supabase/supabase-js")) {
        return { createClient: mockCreateClient };
      }
      throw new Error(`Unexpected Edge Function require: ${id}`);
    };

    const fnRunner = new Function(
      "require",
      "exports",
      "module",
      "Deno",
      "Response",
      "Request",
      "Headers",
      transpiled
    );
    const mod = { exports: {} };
    fnRunner(
      customRequire,
      mod.exports,
      mod,
      mockDeno,
      Response,
      Request,
      Headers
    );
    expect(capturedHandler).toBeTypeOf("function");

    // A) Untrusted CORS origin must not receive "*" or reflection
    const corsRes = await capturedHandler!(
      new Request("https://edge.test/admin-delete-faculty", {
        method: "OPTIONS",
        headers: { Origin: "https://evil.attacker" },
      })
    );
    const acao = corsRes.headers.get("Access-Control-Allow-Origin");

    // B) Target user not found -> 404
    dbBehavior.targetProfile = null;
    dbBehavior.deleteError = { message: "User not found", status: 404 };
    dbBehavior.targetErr = null;
    const notFoundRes = await capturedHandler!(
      new Request("https://edge.test/admin-delete-faculty", {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-jwt",
          "Content-Type": "application/json",
          Origin: "https://mt-tiyi-college-attendance.pages.dev",
        },
        body: JSON.stringify({ userId: TARGET_ID }),
      })
    );

    // C) Last active admin database trigger error -> 409
    dbBehavior.targetProfile = {
      id: TARGET_ID,
      role: "admin",
      is_active: true,
      account_status: "approved",
    };
    dbBehavior.deleteError = {
      message: "Cannot delete the last active administrator.",
    };
    const lastAdminRes = await capturedHandler!(
      new Request("https://edge.test/admin-delete-faculty", {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-jwt",
          "Content-Type": "application/json",
          Origin: "https://mt-tiyi-college-attendance.pages.dev",
        },
        body: JSON.stringify({ userId: TARGET_ID }),
      })
    );

    // D) Raw internal DB error message must NOT be leaked in 500 body
    dbBehavior.targetProfile = null;
    dbBehavior.targetErr = {
      message: 'relation "private.internal_secret_table" does not exist',
    };
    const err500Res = await capturedHandler!(
      new Request("https://edge.test/admin-delete-faculty", {
        method: "POST",
        headers: {
          Authorization: "Bearer valid-jwt",
          "Content-Type": "application/json",
          Origin: "https://mt-tiyi-college-attendance.pages.dev",
        },
        body: JSON.stringify({ userId: TARGET_ID }),
      })
    );
    const errBody = await err500Res.text();

    const failures: string[] = [];
    if (acao === "*" || acao === "https://evil.attacker") {
      failures.push(`CORS leaked ACAO=${String(acao)}`);
    }
    if (notFoundRes.status !== 404) {
      failures.push(`not-found status=${notFoundRes.status} (expected 404)`);
    }
    if (lastAdminRes.status !== 409) {
      failures.push(`last-admin status=${lastAdminRes.status} (expected 409)`);
    }
    if (err500Res.status !== 500 || errBody.includes("private.internal_secret_table")) {
      failures.push(`500 leaked raw error (status=${err500Res.status}, body=${errBody})`);
    }
    expect(failures).toEqual([]);
  });

  it("M13: public/_headers sets Content-Security-Policy, Strict-Transport-Security, and HTML/RSC Cache-Control", () => {
    const headersFile = readRepoFile("public/_headers");
    expect(headersFile).toMatch(/^\s*Content-Security-Policy\s*:/im);
    expect(headersFile).toMatch(
      /^\s*Strict-Transport-Security\s*:\s*max-age=\d+/im
    );
    // Explicit Cache-Control for HTML and/or RSC .txt payloads (max-age=0 / must-revalidate / no-cache)
    const hasHtmlOrRscCacheControl =
      /(?:^|\r?\n)\/(?:\*\.html|\*\.txt|index\.html|absentees|monthly|manage|admin)[^\r\n]*\r?\n(?:[ \t]+[^\r\n]+\r?\n)*[ \t]+Cache-Control\s*:\s*[^\r\n]*(?:max-age=0|no-cache|must-revalidate)/im.test(
        headersFile
      );
    expect(hasHtmlOrRscCacheControl).toBe(true);
  });

  it("M15a: scripts/apply-supabase-migrations.mjs enforces fetch timeout and advisory locking", () => {
    const scriptSrc = readRepoFile("scripts/apply-supabase-migrations.mjs");
    expect(scriptSrc).toMatch(/AbortSignal\.timeout|AbortController/);
    expect(scriptSrc).toMatch(/pg_advisory_(?:xact_)?lock/i);
  });

  it("M15b: scripts/apply-supabase-migrations.mjs applies migration SQL + schema_migrations tracking atomically with AbortSignal", async () => {
    // Behavioral execution against mocked Supabase Management API
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "mig-script-test-"));
    try {
      const migDir = path.join(tmpDir, "supabase", "migrations");
      fs.mkdirSync(migDir, { recursive: true });
      fs.writeFileSync(
        path.join(migDir, "20261227000001_atomic_check.sql"),
        "CREATE TABLE IF NOT EXISTS public.audit_probe_tbl (id text primary key);\n",
        "utf8"
      );

      const capturedQueriesFile = path.join(tmpDir, "queries.json");
      const preloadCode = `
        import fs from "node:fs";
        const logPath = ${JSON.stringify(capturedQueriesFile)};
        const queries = [];
        globalThis.fetch = async (_url, init) => {
          const body = JSON.parse(String(init?.body || "{}"));
          queries.push({ query: body.query || "", hasSignal: Boolean(init?.signal) });
          fs.writeFileSync(logPath, JSON.stringify(queries));
          if (String(body.query).includes("select version from supabase_migrations.schema_migrations")) {
            return new Response(JSON.stringify([]), { status: 200 });
          }
          return new Response(JSON.stringify([]), { status: 200 });
        };
      `;
      const preloadUrl = `data:text/javascript;base64,${Buffer.from(
        preloadCode
      ).toString("base64")}`;

      const exitCode = await new Promise<number>((resolveExit, rejectExit) => {
        const child = spawn(
          process.execPath,
          [
            "--import",
            preloadUrl,
            path.join(REPO_ROOT, "scripts", "apply-supabase-migrations.mjs"),
          ],
          {
            cwd: tmpDir,
            env: {
              ...process.env,
              SUPABASE_PROJECT_REF: "testprojref",
              SUPABASE_ACCESS_TOKEN: "sbp_test_token",
            },
          }
        );
        let stderr = "";
        child.stderr.on("data", (d) => {
          stderr += String(d);
        });
        child.on("error", rejectExit);
        child.on("exit", (code) => {
          if (code !== 0) {
            // Still let assertions inspect recorded queries if it failed cleanly
          }
          void stderr;
          resolveExit(code ?? 1);
        });
      });

      expect(exitCode).toBe(0);
      const queries = JSON.parse(
        fs.readFileSync(capturedQueriesFile, "utf8")
      ) as Array<{ query: string; hasSignal: boolean }>;
      const migrationApplyQuery = queries.find((q) =>
        q.query.includes("audit_probe_tbl")
      );
      expect(migrationApplyQuery).toBeDefined();
      // Migration SQL and schema_migrations insert must be in the SAME SQL query/transaction
      expect(migrationApplyQuery!.query).toMatch(
        /insert\s+into\s+supabase_migrations\.schema_migrations/i
      );
      expect(queries.every((q) => q.hasSignal)).toBe(true);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("H6 & M16: .github/workflows/ enforce permissions, concurrency, timeout-minutes, gated deploys, no `|| true`, out/admin.html check, and pinned SHAs/CLIs", () => {
    const workflowFiles = [
      "ci.yml",
      "deploy-cloudflare.yml",
      "deploy-supabase.yml",
      "supabase-keepalive.yml",
    ];
    const workflows = Object.fromEntries(
      workflowFiles.map((f) => [
        f,
        readRepoFile(path.join(".github", "workflows", f)),
      ])
    ) as Record<string, string>;

    for (const [name, yml] of Object.entries(workflows)) {
      expect(yml, `${name} must declare permissions:`).toMatch(
        /^\s*permissions\s*:/m
      );
      expect(yml, `${name} must declare timeout-minutes:`).toMatch(
        /^\s*timeout-minutes\s*:/m
      );

      // Every `uses:` must pin a 40-char commit SHA
      for (const match of yml.matchAll(/^\s*-?\s*uses\s*:\s*([^\s#]+)/gm)) {
        const ref = match[1]!;
        expect(
          ref,
          `${name}: action "${ref}" must be pinned to a 40-char commit SHA`
        ).toMatch(/@[0-9a-f]{40}$/i);
      }
    }

    // ci.yml checks concurrency and out/admin.html
    expect(workflows["ci.yml"]).toMatch(/^\s*concurrency\s*:/m);
    expect(workflows["ci.yml"]).toMatch(/out\/admin\.html/);

    // deploy-cloudflare.yml checks concurrency, CI gating, pinned wrangler, no `|| true`
    expect(workflows["deploy-cloudflare.yml"]).toMatch(/^\s*concurrency\s*:/m);
    expect(workflows["deploy-cloudflare.yml"]).not.toMatch(/\|\|\s*true/);
    expect(workflows["deploy-cloudflare.yml"]).not.toMatch(
      /npx\s+--yes\s+wrangler\s+pages/
    );
    expect(workflows["deploy-cloudflare.yml"]).toMatch(
      /workflow_run|needs\s*:|uses\s*:.*\.github\/workflows\//
    );

    // deploy-supabase.yml pins Supabase CLI version (not `latest`)
    expect(workflows["deploy-supabase.yml"]).not.toMatch(
      /version\s*:\s*["']?latest["']?/i
    );
  });
});

// ---------------------------------------------------------------------------
// Section 2: scripts/serve-out.mjs Real HTTP Server Security Tests (M12)
// ---------------------------------------------------------------------------

async function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      if (!addr || typeof addr === "string") {
        srv.close();
        reject(new Error("Could not allocate port"));
        return;
      }
      const port = addr.port;
      srv.close(() => resolve(port));
    });
  });
}

async function rawHttpRequest(
  port: number,
  method: string,
  rawTarget: string
): Promise<{
  status: number;
  headers: Record<string, string>;
  body: Buffer;
}> {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: "127.0.0.1", port });
    const chunks: Buffer[] = [];
    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error(`Timeout waiting for ${method} ${rawTarget}`));
    }, 3000);

    socket.on("connect", () => {
      socket.write(
        `${method} ${rawTarget} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`
      );
    });
    socket.on("data", (c) => chunks.push(c));
    socket.on("error", (err) => {
      clearTimeout(timer);
      reject(err);
    });
    socket.on("end", () => {
      clearTimeout(timer);
      const raw = Buffer.concat(chunks);
      const sepIdx = raw.indexOf("\r\n\r\n");
      if (sepIdx === -1) {
        reject(
          new Error(
            `Server closed connection without HTTP response for ${method} ${rawTarget} (received ${raw.length} bytes)`
          )
        );
        return;
      }
      const headText = raw.subarray(0, sepIdx).toString("latin1");
      const body = raw.subarray(sepIdx + 4);
      const lines = headText.split("\r\n");
      const statusMatch = lines[0]?.match(/^HTTP\/\d+\.\d+\s+(\d+)/);
      const status = statusMatch ? Number(statusMatch[1]) : 0;
      const headers: Record<string, string> = {};
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(":");
        if (colon !== -1) {
          headers[line.slice(0, colon).trim().toLowerCase()] = line
            .slice(colon + 1)
            .trim();
        }
      }
      resolve({ status, headers, body });
    });
  });
}

describe("scripts/serve-out.mjs HTTP Security (M12)", () => {
  let tmpDir = "";
  let port = 0;
  let serverProc: ChildProcessWithoutNullStreams | null = null;

  async function isPortOpen(targetPort: number): Promise<boolean> {
    return new Promise((resolve) => {
      const sock = net.createConnection({ host: "127.0.0.1", port: targetPort });
      sock.once("connect", () => {
        sock.destroy();
        resolve(true);
      });
      sock.once("error", () => {
        sock.destroy();
        resolve(false);
      });
    });
  }

  async function ensureServerRunning(): Promise<void> {
    if (serverProc && serverProc.exitCode === null && (await isPortOpen(port))) {
      return;
    }
    if (serverProc && serverProc.exitCode === null) {
      serverProc.kill();
      serverProc = null;
    }

    if (!tmpDir) {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "serve-out-sec-"));
      fs.writeFileSync(
        path.join(tmpDir, "package.json"),
        JSON.stringify({ name: "outside-out-secret-canary" }),
        "utf8"
      );
      fs.writeFileSync(
        path.join(tmpDir, "index.html"),
        "<!doctype html><html><body>OUTSIDE_OUT_INDEX_CANARY</body></html>",
        "utf8"
      );
      fs.mkdirSync(path.join(tmpDir, "out"), { recursive: true });
      fs.writeFileSync(
        path.join(tmpDir, "out", "index.html"),
        "<!doctype html><html><body>MTC_INDEX_OK</body></html>",
        "utf8"
      );
      fs.writeFileSync(
        path.join(tmpDir, "out", "404.html"),
        "<!doctype html><html><body>NOT_FOUND</body></html>",
        "utf8"
      );
    }

    port = await getFreePort();
    serverProc = spawn(
      process.execPath,
      [path.join(REPO_ROOT, "scripts", "serve-out.mjs")],
      {
        cwd: tmpDir,
        env: { ...process.env, PORT: String(port) },
      }
    );

    await new Promise<void>((resolve, reject) => {
      const deadline = Date.now() + 5000;
      const tryConnect = () => {
        if (!serverProc || serverProc.exitCode !== null) {
          reject(new Error(`serve-out.mjs exited early (${serverProc?.exitCode})`));
          return;
        }
        const sock = net.createConnection({ host: "127.0.0.1", port });
        sock.once("connect", () => {
          sock.destroy();
          resolve();
        });
        sock.once("error", () => {
          sock.destroy();
          if (Date.now() > deadline) {
            reject(new Error("Timed out waiting for serve-out.mjs to listen"));
            return;
          }
          setTimeout(tryConnect, 50);
        });
      };
      tryConnect();
    });
  }

  afterAll(async () => {
    if (serverProc && serverProc.exitCode === null) {
      await new Promise<void>((resolve) => {
        serverProc!.once("exit", () => resolve());
        serverProc!.kill();
        setTimeout(resolve, 1000);
      });
    }
    if (tmpDir) {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it("returns HTTP 400 on malformed percent-encoding `/%` and null byte `/%00` without crashing", async () => {
    await ensureServerRunning();
    const badRes = await rawHttpRequest(port, "GET", "/%");
    expect(badRes.status).toBe(400);
    const nullRes = await rawHttpRequest(port, "GET", "/%00");
    expect([400, 404]).toContain(nullRes.status);
    // Server must still be alive afterwards
    const okRes = await rawHttpRequest(port, "GET", "/");
    expect(okRes.status).toBe(200);
  });

  it("blocks path traversal (`/%2e%2e/package.json`, `/../package.json`, and bare `..`) from leaking files outside out/", async () => {
    await ensureServerRunning();
    for (const probe of ["/%2e%2e/package.json", "/../package.json", ".."]) {
      const res = await rawHttpRequest(port, "GET", probe);
      expect([400, 403, 404]).toContain(res.status);
      const text = res.body.toString("utf8");
      expect(text).not.toContain("outside-out-secret-canary");
      expect(text).not.toContain("OUTSIDE_OUT_INDEX_CANARY");
    }
  });

  it("serves HEAD / with HTTP 200 and an empty response body", async () => {
    await ensureServerRunning();
    const res = await rawHttpRequest(port, "HEAD", "/");
    expect(res.status).toBe(200);
    expect(res.body.length).toBe(0);
  });

  it("includes Content-Security-Policy and baseline security headers on responses", async () => {
    await ensureServerRunning();
    const res = await rawHttpRequest(port, "GET", "/");
    expect(res.status).toBe(200);
    expect(res.headers["content-security-policy"]).toBeTruthy();
    expect(res.headers["x-content-type-options"]).toBe("nosniff");
    expect(res.headers["x-frame-options"]).toBe("DENY");
    expect(res.headers["referrer-policy"]).toBeTruthy();
  });
});

// ---------------------------------------------------------------------------
// Section 3: public/sw.js Offline Routing & Cache Tests (M11)
// ---------------------------------------------------------------------------

class MockSwRequest {
  url: string;
  method: string;
  mode: string;
  headers: Headers;

  constructor(
    input: string | MockSwRequest,
    init?: { method?: string; mode?: string; headers?: HeadersInit }
  ) {
    if (typeof input === "string") {
      this.url = new URL(input, "https://app.test").href;
      this.method = init?.method ?? "GET";
      this.mode = init?.mode ?? "cors";
      this.headers = new Headers(init?.headers);
    } else {
      this.url = input.url;
      this.method = init?.method ?? input.method;
      this.mode = init?.mode ?? input.mode;
      this.headers = new Headers(init?.headers ?? input.headers);
    }
  }
}

function createSwVmHarness(options: {
  fetchImpl: (
    input: string | MockSwRequest,
    init?: RequestInit
  ) => Promise<Response>;
  initialCaches?: Record<string, Record<string, Response>>;
}) {
  const origin = "https://app.test";
  const cacheMap = new Map<string, Map<string, Response>>();

  const makeCacheObj = (store: Map<string, Response>) => {
    const toHref = (reqOrUrl: string | MockSwRequest): string => {
      const raw =
        typeof reqOrUrl === "string" ? reqOrUrl : String(reqOrUrl.url);
      return new URL(raw, origin).href;
    };
    const cacheApi = {
      async put(reqOrUrl: string | MockSwRequest, res: Response) {
        store.set(toHref(reqOrUrl), res.clone());
      },
      async match(
        reqOrUrl: string | MockSwRequest,
        opts?: { ignoreSearch?: boolean }
      ) {
        const href = toHref(reqOrUrl);
        if (store.has(href)) return store.get(href)!.clone();
        if (opts?.ignoreSearch) {
          const target = new URL(href);
          const targetNoSearch = `${target.origin}${target.pathname}`;
          for (const [k, v] of store.entries()) {
            const u = new URL(k);
            if (`${u.origin}${u.pathname}` === targetNoSearch) {
              return v.clone();
            }
          }
        }
        return undefined;
      },
      async add(url: string) {
        const res = await options.fetchImpl(url);
        if (!res.ok) throw new Error(`Cache.add failed (${res.status}) for ${url}`);
        await cacheApi.put(url, res);
      },
      async addAll(urls: string[]) {
        await Promise.all(urls.map((u) => cacheApi.add(u)));
      },
    };
    return cacheApi;
  };

  if (options.initialCaches) {
    for (const [cacheName, entries] of Object.entries(options.initialCaches)) {
      const store = new Map<string, Response>();
      for (const [k, res] of Object.entries(entries)) {
        store.set(new URL(k, origin).href, res.clone());
      }
      cacheMap.set(cacheName, store);
    }
  }

  const caches = {
    async open(name: string) {
      let store = cacheMap.get(name);
      if (!store) {
        store = new Map();
        cacheMap.set(name, store);
      }
      return makeCacheObj(store);
    },
    async keys() {
      return Array.from(cacheMap.keys());
    },
    async delete(name: string) {
      return cacheMap.delete(name);
    },
    async match(
      reqOrUrl: string | MockSwRequest,
      opts?: { ignoreSearch?: boolean }
    ) {
      for (const store of cacheMap.values()) {
        const hit = await makeCacheObj(store).match(reqOrUrl, opts);
        if (hit) return hit;
      }
      return undefined;
    },
  };

  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const contextObj: Record<string, unknown> = {
    location: new URL(`${origin}/sw.js`),
    caches,
    fetch: options.fetchImpl,
    clients: { claim: async () => undefined },
    skipWaiting: async () => undefined,
    addEventListener: (type: string, fn: (event: unknown) => void) => {
      const arr = listeners.get(type) ?? [];
      arr.push(fn);
      listeners.set(type, arr);
    },
    Response,
    Request: MockSwRequest,
    Headers,
    URL,
  };
  contextObj.self = contextObj;

  const swSource = readRepoFile("public/sw.js");
  vm.runInNewContext(swSource, contextObj, { filename: "public/sw.js" });

  return {
    async dispatchInstall(): Promise<void> {
      const waitPromises: Promise<unknown>[] = [];
      for (const fn of listeners.get("install") ?? []) {
        fn({ waitUntil: (p: Promise<unknown>) => waitPromises.push(p) });
      }
      await Promise.all(waitPromises);
    },
    async dispatchNavigate(urlPath: string): Promise<Response> {
      let responded: Promise<Response> | null = null;
      const waitPromises: Promise<unknown>[] = [];
      const req = new MockSwRequest(urlPath, {
        method: "GET",
        mode: "navigate",
      });
      for (const fn of listeners.get("fetch") ?? []) {
        fn({
          request: req,
          respondWith: (p: Promise<Response> | Response) => {
            responded = Promise.resolve(p);
          },
          waitUntil: (p: Promise<unknown>) => waitPromises.push(p),
        });
      }
      if (!responded) {
        throw new Error(`sw.js did not call respondWith for navigate ${urlPath}`);
      }
      const res = await responded;
      await Promise.allSettled(waitPromises);
      return res;
    },
  };
}

describe("public/sw.js Offline Routing & Cache (M11)", () => {
  it("resolves offline sub-route navigations (/absentees, /monthly, /manage, /admin) to matching .html cache entries instead of /", async () => {
    const htmlRes = (marker: string) =>
      new Response(`<!doctype html><html><body>${marker}</body></html>`, {
        status: 200,
        headers: { "Content-Type": "text/html; charset=utf-8" },
      });

    const sw = createSwVmHarness({
      fetchImpl: async () => {
        throw new TypeError("NetworkError: offline");
      },
      initialCaches: {
        "mtc-attendance-dev": {
          "/": htmlRes("ROOT_ROLL_CALL_HTML"),
          "/absentees.html": htmlRes("ROUTE_ABSENTEES_HTML"),
          "/monthly.html": htmlRes("ROUTE_MONTHLY_HTML"),
          "/manage.html": htmlRes("ROUTE_MANAGE_HTML"),
          "/admin.html": htmlRes("ROUTE_ADMIN_HTML"),
        },
      },
    });

    const expectations: Array<[string, string]> = [
      ["/absentees", "ROUTE_ABSENTEES_HTML"],
      ["/monthly", "ROUTE_MONTHLY_HTML"],
      ["/manage", "ROUTE_MANAGE_HTML"],
      ["/manage?tab=college", "ROUTE_MANAGE_HTML"],
      ["/admin", "ROUTE_ADMIN_HTML"],
    ];

    for (const [route, expectedMarker] of expectations) {
      const res = await sw.dispatchNavigate(route);
      const body = await res.text();
      expect(res.status).toBe(200);
      expect(body, `Offline navigation to ${route} served wrong HTML`).toContain(
        expectedMarker
      );
      expect(body).not.toContain("ROOT_ROLL_CALL_HTML");
    }
  });

  it("never falls back to / (index.html) when an uncached sub-route is navigated offline", async () => {
    const sw = createSwVmHarness({
      fetchImpl: async () => {
        throw new TypeError("NetworkError: offline");
      },
      initialCaches: {
        "mtc-attendance-dev": {
          "/": new Response("<html><body>ROOT_ROLL_CALL_HTML</body></html>", {
            status: 200,
            headers: { "Content-Type": "text/html" },
          }),
        },
      },
    });

    for (const route of ["/absentees", "/monthly", "/manage", "/admin"]) {
      const res = await sw.dispatchNavigate(route);
      const body = await res.text();
      expect(
        res.status,
        `Uncached offline navigation to ${route} must not serve HTTP 200 root fallback`
      ).not.toBe(200);
      expect(body).not.toContain("ROOT_ROLL_CALL_HTML");
    }
  });

  it("rejects install waitUntil when precache fetch returns HTTP 500 or fails over network", async () => {
    const swWith500 = createSwVmHarness({
      fetchImpl: async (input) => {
        const pathname = new URL(
          typeof input === "string" ? input : input.url,
          "https://app.test"
        ).pathname;
        if (pathname === "/monthly") {
          return new Response("Internal Server Error", { status: 500 });
        }
        return new Response("ok", { status: 200 });
      },
    });

    await expect(swWith500.dispatchInstall()).rejects.toThrow();

    const swWithNetworkErr = createSwVmHarness({
      fetchImpl: async (input) => {
        const pathname = new URL(
          typeof input === "string" ? input : input.url,
          "https://app.test"
        ).pathname;
        if (pathname === "/admin") {
          throw new TypeError("Failed to fetch");
        }
        return new Response("ok", { status: 200 });
      },
    });

    await expect(swWithNetworkErr.dispatchInstall()).rejects.toThrow();
  });
});

// ---------------------------------------------------------------------------
// Section 4: UI Contrast & Component Contract Tests (H16, H13, M19, Low UI)
// ---------------------------------------------------------------------------

function loadTranspiledTsxModule<T = Record<string, unknown>>(
  relPath: string,
  mocks: Record<string, unknown>
): T {
  const absPath = path.join(REPO_ROOT, relPath);
  const source = fs.readFileSync(absPath, "utf8");
  const transpiled = ts.transpileModule(source, {
    fileName: absPath,
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      jsx: ts.JsxEmit.ReactJSX,
      esModuleInterop: true,
    },
  }).outputText;

  const nodeRequire = createRequire(absPath);
  const mod = { exports: {} as T };
  const customRequire = (id: string): unknown => {
    if (Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    if (id.startsWith("./") && Object.prototype.hasOwnProperty.call(mocks, id)) {
      return mocks[id];
    }
    return nodeRequire(id);
  };

  const runner = new Function(
    "require",
    "exports",
    "module",
    "__filename",
    "__dirname",
    transpiled
  );
  runner(customRequire, mod.exports, mod, absPath, path.dirname(absPath));
  return mod.exports;
}

describe("UI Contrast & Component Contract Tests (H16, H13, M19, Low UI)", () => {
  it("H16: active P/A/L button fills vs white text and error ink on #FDECEC meet WCAG AA (>= 4.5:1)", () => {
    const css = readRepoFile("src/app/globals.css");
    const { resolveValue } = resolveCssTokens(css);

    for (const status of ["P", "A", "L"] as const) {
      const ruleRegex = new RegExp(
        `\\.pal-btn-wrap\\[data-active="true"\\]\\[data-status="${status}"\\]\\s+\\.pal-btn-box\\s*\\{([\\s\\S]*?)\\}`,
        "i"
      );
      const match = css.match(ruleRegex);
      expect(match, `Missing active .pal-btn-box CSS rule for ${status}`).toBeTruthy();
      const body = match![1]!;
      const bgMatch = body.match(/background-color\s*:\s*([^;]+);/i);
      const fgMatch = body.match(/(?:^|[\s;])color\s*:\s*([^;]+);/i);
      expect(bgMatch).toBeTruthy();
      expect(fgMatch).toBeTruthy();

      const bgHex = resolveValue(bgMatch![1]!);
      const fgHex = resolveValue(fgMatch![1]!);
      const ratio = contrastRatio(fgHex, bgHex);
      expect(
        ratio,
        `Active ${status} button contrast (${fgHex} on ${bgHex}) = ${ratio.toFixed(2)}:1 < 4.5:1`
      ).toBeGreaterThanOrEqual(4.5);
    }

    // Error ink tokens in globals.css against #FDECEC tint
    const absentTint = resolveValue("var(--status-absent-tint)");
    const absentInk = resolveValue("var(--ink-absent)");
    expect(contrastRatio(absentInk, absentTint)).toBeGreaterThanOrEqual(4.5);

    // Inline error / destructive text and white-text button colors in components must also pass >= 4.5:1
    const collegeTab = readRepoFile(
      "src/components/manage/ManageCollegeTab.tsx"
    );
    const listsTab = readRepoFile("src/components/manage/ManageListsTab.tsx");
    for (const [fileLabel, src] of [
      ["ManageCollegeTab.tsx", collegeTab],
      ["ManageListsTab.tsx", listsTab],
    ] as const) {
      // Check text-[#HEX] paired with bg-[#FDECEC]
      for (const m of src.matchAll(
        /className="[^"]*bg-\[(#[0-9A-Fa-f]{6})\][^"]*text-\[(#[0-9A-Fa-f]{6})\][^"]*"/g
      )) {
        const bg = m[1]!;
        const fg = m[2]!;
        const ratio = contrastRatio(fg, bg);
        expect(
          ratio,
          `${fileLabel}: ${fg} on ${bg} contrast ${ratio.toFixed(2)}:1 < 4.5:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
      // Check bg-[#HEX] paired with text-white
      for (const m of src.matchAll(
        /className="[^"]*bg-\[(#[0-9A-Fa-f]{6})\][^"]*text-white[^"]*"/g
      )) {
        const bg = m[1]!;
        const ratio = contrastRatio("#FFFFFF", bg);
        expect(
          ratio,
          `${fileLabel}: white on ${bg} contrast ${ratio.toFixed(2)}:1 < 4.5:1`
        ).toBeGreaterThanOrEqual(4.5);
      }
      // Check standalone error <p> text-[#E14C4C] on white
      for (const m of src.matchAll(
        /<p[^>]*className="[^"]*text-\[(#[0-9A-Fa-f]{6})\][^"]*"/g
      )) {
        const fg = m[1]!;
        if (fg.toUpperCase() === "#E14C4C") {
          const ratio = contrastRatio(fg, "#FFFFFF");
          expect(
            ratio,
            `${fileLabel}: error text ${fg} on #FFFFFF contrast ${ratio.toFixed(2)}:1 < 4.5:1`
          ).toBeGreaterThanOrEqual(4.5);
        }
      }
    }
  });

  it("MonthlyView.tsx renders held === 0 '—' with muted #94A3B8 (not green #1E7E57)", () => {
    const src = readRepoFile("src/components/MonthlyView.tsx");
    const sf = ts.createSourceFile(
      "MonthlyView.tsx",
      src,
      ts.ScriptTarget.Latest,
      true
    );

    const pctColorExprs: ts.Expression[] = [];
    const visit = (node: ts.Node) => {
      if (ts.isJsxElement(node)) {
        const hasFormatCall = node.children.some(
          (ch) =>
            ts.isJsxExpression(ch) &&
            ch.expression &&
            ch.expression.getText(sf).includes("formatPercentageOrDash")
        );
        if (hasFormatCall) {
          for (const attr of node.openingElement.attributes.properties) {
            if (
              ts.isJsxAttribute(attr) &&
              ts.isIdentifier(attr.name) &&
              attr.name.text === "style" &&
              attr.initializer &&
              ts.isJsxExpression(attr.initializer) &&
              attr.initializer.expression &&
              ts.isObjectLiteralExpression(attr.initializer.expression)
            ) {
              for (const prop of attr.initializer.expression.properties) {
                if (
                  ts.isPropertyAssignment(prop) &&
                  prop.name.getText(sf) === "color"
                ) {
                  pctColorExprs.push(prop.initializer);
                }
              }
            }
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    expect(pctColorExprs.length).toBeGreaterThanOrEqual(3);

    for (const expr of pctColorExprs) {
      const exprText = expr.getText(sf);
      // Determine parameter name (`row` or `sub` or helper call)
      const varName = /\bsub\b/.test(exprText) ? "sub" : "row";
      let evalFn: (item: { held: number; isShortage: boolean }) => string;
      if (/\b(row|sub)\./.test(exprText)) {
        evalFn = new Function(varName, `return (${exprText});`) as (item: {
          held: number;
          isShortage: boolean;
        }) => string;
      } else {
        // Fallback if extracted to a variable like `pctColor` in scope
        const varMatch = src.match(
          new RegExp(`const\\s+${exprText}\\s*=\\s*([\\s\\S]*?);`)
        );
        expect(varMatch, `Could not resolve color expr ${exprText}`).toBeTruthy();
        const rhs = varMatch![1]!;
        const rhsVar = /\bsub\b/.test(rhs) ? "sub" : "row";
        evalFn = new Function(rhsVar, `return (${rhs});`) as (item: {
          held: number;
          isShortage: boolean;
        }) => string;
      }

      expect(
        evalFn({ held: 0, isShortage: false }),
        `Color expression "${exprText}" must return #94A3B8 when held === 0`
      ).toBe("#94A3B8");
      expect(evalFn({ held: 5, isShortage: true })).toBe("#C93636");
      expect(evalFn({ held: 5, isShortage: false })).toBe("#1E7E57");
    }
  });

  it("AppShell.tsx mobile nav does NOT highlight Roll Call (tab index 0) when activeRoute is 'admin'", () => {
    const IconsMod = loadTranspiledTsxModule("src/components/Icons.tsx", {});
    const { AppShell } = loadTranspiledTsxModule<{
      AppShell: React.ComponentType<{
        activeRoute: "roll-call" | "absentees" | "monthly" | "manage" | "admin";
        children?: React.ReactNode;
      }>;
    }>("src/components/AppShell.tsx", {
      "next/image": {
        __esModule: true,
        default: (props: Record<string, unknown>) =>
          React.createElement("img", {
            src: String(props.src ?? ""),
            alt: String(props.alt ?? ""),
            className: String(props.className ?? ""),
          }),
      },
      "next/link": {
        __esModule: true,
        default: ({
          href,
          children,
          ...rest
        }: {
          href: string;
          children?: React.ReactNode;
          [k: string]: unknown;
        }) =>
          React.createElement(
            "a",
            {
              href,
              className: rest.className,
              "aria-current": rest["aria-current"],
            },
            children
          ),
      },
      "./FacultyModal": {
        FacultyModal: () => null,
        useInstitutionSettings: () => ({
          college_name: "Mount Tiyi College",
          faculty_name: "Test Faculty",
        }),
      },
      "./Icons": IconsMod,
      "./useAppBootstrap": {
        useAppBootstrap: () => ({
          isSyncing: false,
          authState: {
            configured: true,
            status: "approved",
            user: { id: "u1", role: "admin", displayName: "Principal" },
            pendingRequestCount: 0,
          },
        }),
      },
    });

    const adminHtml = renderToStaticMarkup(
      React.createElement(
        AppShell,
        { activeRoute: "admin" },
        React.createElement("div", null, "Admin Body")
      )
    );
    const mobileNavMatch = adminHtml.match(
      /<nav[^>]*aria-label="Mobile navigation"[^>]*>[\s\S]*?<\/nav>/
    );
    expect(mobileNavMatch).toBeTruthy();
    const mobileNavHtml = mobileNavMatch![0]!;

    expect(mobileNavHtml).not.toContain('aria-current="page"');
    if (mobileNavHtml.includes("mobile-tab-indicator")) {
      expect(mobileNavHtml).not.toMatch(/--active-tab-idx\s*:\s*0(?:\D|$)/);
    }

    // Control check: roll-call activeRoute still highlights Roll Call
    const rollCallHtml = renderToStaticMarkup(
      React.createElement(
        AppShell,
        { activeRoute: "roll-call" },
        React.createElement("div", null, "Roll Call Body")
      )
    );
    const rcNav = rollCallHtml.match(
      /<nav[^>]*aria-label="Mobile navigation"[^>]*>[\s\S]*?<\/nav>/
    )![0]!;
    expect(rcNav).toContain('aria-current="page"');
    expect(rcNav).toContain("mobile-tab-indicator");
    expect(rcNav).toMatch(/--active-tab-idx\s*:\s*0(?:\D|$)/);
  });

  it("H12 & M11: AppBootstrapProvider.tsx guards controllerchange reload on pre-existing controller, calls reg.update(), and cleans up controllerchange listener", () => {
    const src = readRepoFile("src/components/AppBootstrapProvider.tsx");
    const sf = ts.createSourceFile(
      "AppBootstrapProvider.tsx",
      src,
      ts.ScriptTarget.Latest,
      true
    );

    // Find the useEffect containing serviceWorker.register
    let swEffectText = "";
    const findSwEffect = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(sf) === "useEffect" &&
        /serviceWorker\s*\.\s*register/.test(node.getText(sf))
      ) {
        swEffectText = node.getText(sf);
      }
      ts.forEachChild(node, findSwEffect);
    };
    findSwEffect(sf);
    expect(swEffectText).toBeTruthy();

    // Must verify a controller existed BEFORE reloading on controllerchange
    const ctrlHandlerMatch = swEffectText.match(
      /addEventListener\s*\(\s*["']controllerchange["'][\s\S]*?\}\s*\)/
    );
    expect(ctrlHandlerMatch).toBeTruthy();
    // Look for an explicit guard variable / controller ref inside controllerchange (beyond `!refreshing`)
    const ctrlBody = ctrlHandlerMatch![0];
    const hasControllerCheckInBody =
      /(?:hadController|previousController|wasControlled|initialController|hasController|controller)/i.test(
        ctrlBody
      );
    const capturesControllerBeforeReload =
      /(?:Boolean|!!)\s*\(\s*navigator\.serviceWorker\.controller\s*\)|navigator\.serviceWorker\.controller\s*!==?\s*null/.test(
        swEffectText.slice(0, swEffectText.indexOf("controllerchange"))
      );
    expect(hasControllerCheckInBody && capturesControllerBeforeReload).toBe(
      true
    );

    // Must trigger reg.update() on lifecycle/focus/visibility/online
    expect(src).toMatch(/\.update\s*\(\s*\)/);

    // Must remove controllerchange listener on unmount cleanup
    let hasRemoveControllerChange = false;
    const visit = (node: ts.Node) => {
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(sf).includes("removeEventListener") &&
        node.arguments[0]?.getText(sf).includes("controllerchange")
      ) {
        hasRemoveControllerChange = true;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(hasRemoveControllerChange).toBe(true);
  });

  it("H13: AdminPortalView.tsx preserves nextRole ('hod' vs 'faculty') on admin demotion confirmation", () => {
    const src = readRepoFile("src/components/AdminPortalView.tsx");
    const sf = ts.createSourceFile(
      "AdminPortalView.tsx",
      src,
      ts.ScriptTarget.Latest,
      true
    );

    // ConfirmAction union for kind: "demote" must carry nextRole / targetRole
    let demoteTypeHasNextRole = false;
    let roleSelectPassesNextRole = false;
    let confirmUsesDynamicNextRole = false;

    const visit = (node: ts.Node) => {
      if (ts.isTypeAliasDeclaration(node) && node.name.text === "ConfirmAction") {
        const text = node.getText(sf);
        demoteTypeHasNextRole =
          /kind:\s*["']demote["'][\s\S]*?(?:nextRole|targetRole)\s*:/.test(text);
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(sf) === "setConfirmAction"
      ) {
        const argText = node.arguments[0]?.getText(sf) ?? "";
        if (
          argText.includes('"demote"') &&
          /\b(?:nextRole|targetRole)\b/.test(argText)
        ) {
          roleSelectPassesNextRole = true;
        }
      }
      if (ts.isIfStatement(node)) {
        const condText = node.expression.getText(sf);
        if (
          condText.includes('activeConfirm.kind === "demote"') &&
          /activeConfirm\.(?:nextRole|targetRole)/.test(
            node.thenStatement.getText(sf)
          )
        ) {
          confirmUsesDynamicNextRole = true;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);

    expect(demoteTypeHasNextRole).toBe(true);
    expect(roleSelectPassesNextRole).toBe(true);
    expect(confirmUsesDynamicNextRole).toBe(true);
  });

  it("H11 & Low UI: RollCallView.tsx guards unsaved changes on beforeunload/navigation, protects dirty state on live sync reload, and clears searchQuery on context switch", () => {
    const src = readRepoFile("src/components/RollCallView.tsx");
    const sf = ts.createSourceFile(
      "RollCallView.tsx",
      src,
      ts.ScriptTarget.Latest,
      true
    );

    // 1. beforeunload unsaved-changes guard
    expect(src).toMatch(/addEventListener\s*\(\s*["']beforeunload["']/);
    expect(src).toMatch(/removeEventListener\s*\(\s*["']beforeunload["']/);

    // 2. Navigation links inside RollCallView must guard unsaved edits
    const unguardedLinks: string[] = [];
    let effect1Node: ts.CallExpression | null = null;
    const visit = (node: ts.Node) => {
      if (ts.isJsxOpeningElement(node) && node.tagName.getText(sf) === "Link") {
        const text = node.getText(sf);
        if (!text.includes("onClick") && !text.includes("hasUnsavedChanges")) {
          unguardedLinks.push(text);
        }
      }
      if (
        ts.isCallExpression(node) &&
        node.expression.getText(sf) === "useEffect" &&
        node.getText(sf).includes("buildBaselineStatusMap")
      ) {
        effect1Node = node;
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
    expect(unguardedLinks).toEqual([]);

    // 3. Context-switch reset effect clears searchQuery alongside statusFilter
    const ctxResetMatch = src.match(
      /useEffect\s*\(\s*\(\)\s*=>\s*\{([\s\S]*?)\}\s*,\s*\[\s*queriedContextKey\s*\]\s*\)/
    );
    expect(ctxResetMatch).toBeTruthy();
    expect(ctxResetMatch![1]).toMatch(/setSearchQuery\s*\(\s*["']{2}\s*\)/);

    // 4. Effect 1 must not unconditionally overwrite dirty unsaved marks on loadedRecordsSignature refresh
    expect(effect1Node).toBeTruthy();
    const effect1Text = (effect1Node as unknown as ts.Node).getText(sf);
    const depsText =
      (effect1Node as unknown as ts.CallExpression).arguments[1]?.getText(sf) ??
      "";
    const dependsOnlyOnSnapshotKey = /^\[\s*sessionSnapshotKey\s*\]$/.test(
      depsText
    );
    const hasDirtyOrContextGuard =
      /hasUnsaved|isDirty|dirty|lastLoaded|prevContext|lastContext/i.test(
        effect1Text
      );
    expect(!dependsOnlyOnSnapshotKey || hasDirtyOrContextGuard).toBe(true);
  });

  it("M19: ManageCollegeTab.tsx defers JSON Blob URL revocation and keeps file input keyboard-accessible", () => {
    const src = readRepoFile("src/components/manage/ManageCollegeTab.tsx");
    const exportMatch = src.match(
      /const\s+handleExportJson\s*=\s*async[\s\S]*?\};/
    );
    expect(exportMatch).toBeTruthy();
    // Must not call URL.revokeObjectURL synchronously immediately after a.click()
    expect(exportMatch![0]).not.toMatch(/a\.click\(\);\s*URL\.revokeObjectURL/);
    expect(exportMatch![0]).toMatch(/setTimeout[\s\S]*revokeObjectURL/);

    // File input should not use display:none (`hidden`), use `sr-only` so keyboard users can activate it
    const fileInputMatch = src.match(/<input[^>]*type="file"[^>]*>/);
    expect(fileInputMatch).toBeTruthy();
    expect(fileInputMatch![0]).not.toMatch(/className="[^"]*\bhidden\b/);
  });
});
