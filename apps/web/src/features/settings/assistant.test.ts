// Settings' Assistant Mode section beyond its rows: what keeps a kind or web search from running, and
// the MCP servers.
import { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { describe, expect, test } from "vitest";
import { settingsQuery } from "@/components/settings-form/queries";
import type { AssistantStatus, McpServersResponse } from "@/lib/api";
import { statusQuery } from "@/lib/query";
import { markup, textOf } from "@/test/app";
import { showSelects } from "@/test/parts";
import { settingsOf } from "@/test/settings";
import { HEALTHY } from "@/test/status";
import { AssistantCard, KindsCard } from "./assistant";
import { commandLine, McpServersCard, mcpServersQuery } from "./mcp-card";

/** What `Card` says of tasks in this state, over the rows it needs. */
function says(
  Card: typeof AssistantCard,
  row: string | readonly string[],
  assistant: Partial<AssistantStatus>,
) {
  const client = new QueryClient();
  client.setQueryData(settingsQuery().queryKey, settingsOf("milky-green"));
  client.setQueryData(statusQuery.queryKey, {
    ...HEALTHY,
    assistant: { ...HEALTHY.assistant, ...assistant },
  });
  return textOf(
    markup(createElement(Card, { paths: [row], title: "", description: "" }), { client }),
  );
}

test("Models by Kind shows whose account a kind follows, and why it runs on Assistant Mode's model for now", () => {
  showSelects();
  const coding = "Anthropic needs a model: set ASSISTANT_CODING_MODEL";
  const said = says(KindsCard, ["assistant.coding.provider", "assistant.coding.model"], {
    kinds: { quick: null, coding, research: null },
  });
  expect(said).toContain("Same as Assistant Tasks (OpenRouter)");
  expect(said).toContain(`Coding tasks run on Assistant Mode's model for now ${coding}`);
  expect(said).not.toContain("Quick tasks run on");
});

test("the Assistant Mode card says why web search is off once an account is chosen for it", () => {
  const search = (problem: string | null) =>
    says(AssistantCard, "assistant.search.provider", { search: { on: false, problem } });
  expect(search("No key for OpenRouter")).toContain("Web search is off: No key for OpenRouter");
  expect(search(null)).not.toContain("Web search is off");
});

describe("MCP Servers", () => {
  function card(answer: Partial<McpServersResponse>): string {
    const client = new QueryClient();
    client.setQueryData(mcpServersQuery.queryKey, {
      path: "/h/mcp.json",
      servers: [],
      errors: [],
      ...answer,
    });
    return markup(createElement(McpServersCard), { client });
  }

  test("warns that a server is a program, and lists each with its switch, its Always and the secrets it lacks", () => {
    const html = card({
      servers: [
        {
          name: "github",
          command: "docker",
          args: ["run", "-i", "--rm", "--init", "ghcr.io/github/github-mcp-server"],
          enabled: true,
          description: "Issues and pull requests",
          alwaysAllow: ["get_issue", "search_issues"],
          needs: [
            { name: "GITHUB_TOKEN", set: false },
            { name: "OTHER", set: true },
          ],
          problem: null,
        },
      ],
    });
    const said = textOf(html);
    expect(said).toContain("Only Add Programs You Trust");
    expect(said).toContain("from /h/mcp.json");
    expect(said).toContain("docker run -i --rm --init ghcr.io/github/github-mcp-server");
    expect(html).toMatch(/role="switch" aria-checked="true"/);
    expect(html).toContain('aria-label="Stop Always Allowing get_issue"');
    expect(html).toContain('aria-label="Stop Always Allowing search_issues"');
    expect(said).toContain(
      "Needs GITHUB_TOKEN: set it in credentials.json's mcpSecrets or the environment",
    );
    expect(said).not.toContain("Needs OTHER");
  });

  test("with none, shows where they go and an example; a file that doesn't parse says nothing starts", () => {
    const empty = textOf(card({}));
    expect(empty).toContain("No servers yet. Add them to /h/mcp.json");
    expect(empty).toContain('"mcpServers"');
    // A key goes in by reference.
    expect(empty).toContain(`"GITHUB_PERSONAL_ACCESS_TOKEN": "\${GITHUB_TOKEN}"`);
    expect(empty).toContain(`write \${NAME} where one goes`);
    expect(textOf(card({ errors: ["/h/mcp.json isn't valid JSON"] }))).toContain(
      "No MCP server starts until mcp.json is fixed /h/mcp.json isn't valid JSON",
    );
  });

  test("a broken entry keeps its switch, unless it isn't an object, which only the file changes", () => {
    const broken = { enabled: true, alwaysAllow: [], needs: [] };
    const html = card({
      servers: [
        { ...broken, name: "odd", problem: 'server "odd": tools must be an array of strings' },
        {
          ...broken,
          name: "listed",
          problem: 'server "listed" must be an object',
          unchangeable: true,
        },
      ],
    });
    const control = (name: string) =>
      html.split(`data-mcp-server="${name}"`)[1]?.match(/<button[^>]*role="switch"[^>]*>/)?.[0];
    expect(control("odd")).not.toContain('disabled=""');
    expect(control("listed")).toContain('disabled=""');
  });

  test("a server's command reads as mcp.json writes it, its references unresolved", () => {
    expect(commandLine({ command: "npx", args: ["-y", `\${PKG}`] })).toBe(`npx -y \${PKG}`);
    expect(commandLine({ command: undefined, args: undefined })).toBe("");
    expect(commandLine({ command: "npx", args: ["my server", "", 'say "hi"'] })).toBe(
      'npx "my server" "" "say \\"hi\\""',
    );
  });
});
