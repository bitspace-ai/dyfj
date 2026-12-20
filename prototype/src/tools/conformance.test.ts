// The tool conformance kit over every tool the catalog can register: the
// builtins, with every dependency supplied, and the commands the external MCP
// adapter derives from configuration (a generic read tool, a generic write
// tool, bounded Linear issue creation, and the web search and fetch
// capabilities). No executor runs and nothing reaches the network: discovery
// and calls are injected.

import assert from "node:assert/strict";
import { test } from "node:test";
import { toolConformance } from "../../testing/conformance/tool.ts";
import { parseMcpServersConfig } from "../config/mod.ts";
import saveIssueSchema from "../extensions/linear/linear-save-issue-schema.fixture.ts";
import { buildLinearIssueCreationCommand } from "../extensions/linear/mod.ts";
import { buildExternalMcpCommands } from "./mcp/adapter.ts";
import { buildToolCatalog, RootAnchors } from "./mod.ts";

const builtins = buildToolCatalog({
  readMemory: () => "memory",
  searchMemory: () => "recall",
  rootAnchors: new RootAnchors(),
  listModels: async () => ({ models: [] }),
}, {
  loopback: true,
  allowedMemorySlugs: ["kit-memory"],
  workspaceRoot: "/kit-workspace",
});

const discovered = {
  get_issue: {
    type: "object",
    required: ["id"],
    properties: { id: { type: "string" } },
    additionalProperties: false,
  },
  create_comment: {
    type: "object",
    required: ["issueId", "body"],
    properties: { issueId: { type: "string" }, body: { type: "string" } },
  },
  // The nullable filter shape a configured query tool advertises, so the kit's
  // generic validation checks cover it: wrong-typed values are still refused,
  // and null stays a legal value the executor may receive.
  query_issues: {
    type: "object",
    required: ["team"],
    properties: {
      team: { type: ["string", "null"] },
      query: { type: ["string", "null"], enum: ["all", null] },
      assignee: { type: ["string", "null"] },
    },
    additionalProperties: false,
  },
  save_issue: saveIssueSchema,
  web_search: {
    type: "object",
    required: ["query"],
    properties: { query: { type: "string" }, max_results: { type: "integer" } },
  },
  web_extract: {
    type: "object",
    required: ["urls"],
    properties: { urls: { type: "array", items: { type: "string" } } },
  },
} as const;

const external = await buildExternalMcpCommands(
  parseMcpServersConfig({
    mcp: {
      servers: [{
        id: "linear",
        transport: "streamable_http",
        url: "https://mcp.linear.invalid/mcp",
        minimum_clearance: "loopback",
        auth: { type: "bearer", secret: "linear_mcp" },
        tools: [
          { name: "get_issue", effect: "read", approval: "allow" },
          { name: "query_issues", effect: "read", approval: "allow" },
          { name: "create_comment", effect: "write_external", approval: "ask" },
          { name: "save_issue", effect: "write_external", approval: "ask" },
        ],
        linear_issue_creation: {
          team_id: "team_kit_01",
          projects: { "Kit Project": "project_kit_01" },
        },
      }, {
        id: "web",
        transport: "streamable_http",
        url: "https://mcp.web.invalid/mcp",
        minimum_clearance: "remote",
        auth: { type: "bearer", secret: "web_mcp" },
        tools: [
          { name: "web_search", effect: "read", approval: "allow" },
          { name: "web_extract", effect: "read", approval: "allow" },
        ],
        capabilities: { search_tool: "web_search", fetch_tool: "web_extract" },
      }],
    },
  }, "/kit/config.toml"),
  { linear_mcp: "kit-token", web_mcp: "kit-token" },
  {
    // The Linear extension builds the bounded issue creation, as at boot.
    buildIssueCreationCommand: buildLinearIssueCreationCommand,
    discover: ({ server }) =>
      Promise.resolve({
        revision: "2026-07-28",
        tools: server.tools.map(({ name }) => ({
          name,
          inputSchema: discovered[name as keyof typeof discovered],
        })),
      }),
    call: () => Promise.reject(new Error("the kit never runs an executor")),
  },
);

test("the kit's external MCP fixture derives every command shape", () => {
  assert.deepStrictEqual(external.commands.map((command) => command.id), [
    "mcp.linear.get_issue",
    "mcp.linear.query_issues",
    "mcp.linear.create_comment",
    "mcp.linear.create_issue",
    "web_search",
    "web_fetch",
  ]);
});

test("the kit covers every builtin tool", () => {
  assert.deepStrictEqual(builtins.list().map((command) => command.id), [
    "memory.read",
    "memory.search",
    "read_file",
    "list_files",
    "grep_files",
    "glob_files",
    "write_file",
    "edit_file",
    "bash",
    "git",
    "remote_git",
    "workbench.models",
  ]);
});

toolConformance({ name: "builtin", catalog: builtins });
toolConformance({
  name: "external MCP",
  catalog: buildToolCatalog({}, {}, external.commands, []),
});
