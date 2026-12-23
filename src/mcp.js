// MCP server definition, shared by the stdio entry (local agents) and the
// HTTP /mcp endpoint (remote agents).
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { z } from 'zod';
import { scanUrl, listChecks, reportToText, ScanError } from './audit.js';

export function createMcpServer() {
  const server = new McpServer({ name: 'legible', version: '0.1.0' });

  server.registerTool(
    'audit_site',
    {
      title: 'Audit a site for AI agent readiness',
      description:
        'Scans a public website or docs URL with the agentic-seo checks (robots.txt, llms.txt, AGENTS.md, ' +
        'content structure, markdown availability, token budget, meta tags, skill.md, agent permissions, ' +
        'copy-for-AI) and returns a score out of 100, a letter grade, per-check results and a ranked fix list.',
      inputSchema: {
        url: z.string().min(3).describe('Domain or URL to scan, e.g. "example.com" or "https://docs.example.com"'),
        fresh: z.boolean().optional().describe('Skip the 10-minute cache and rescan now'),
      },
      annotations: { readOnlyHint: true, openWorldHint: true },
    },
    async ({ url, fresh }) => {
      try {
        const report = await scanUrl(url, { fresh });
        return {
          content: [
            { type: 'text', text: reportToText(report) },
            { type: 'text', text: JSON.stringify(report) },
          ],
        };
      } catch (err) {
        const msg = err instanceof ScanError ? err.message : `Scan failed: ${err.message}`;
        return { isError: true, content: [{ type: 'text', text: msg }] };
      }
    }
  );

  server.registerTool(
    'list_checks',
    {
      title: 'List the audit checks',
      description: 'Lists every check the audit runs, with its category and the points it is worth.',
      inputSchema: {},
      annotations: { readOnlyHint: true },
    },
    async () => {
      const checks = await listChecks();
      const text = checks.map((c) => `- ${c.id} (${c.category}, ${c.maxScore} pts): ${c.name}`).join('\n');
      return { content: [{ type: 'text', text }, { type: 'text', text: JSON.stringify(checks) }] };
    }
  );

  server.registerPrompt(
    'fix_agent_readiness',
    {
      title: 'Audit and fix my site',
      description: 'Audit a site, then propose concrete file changes for the top issues.',
      argsSchema: { url: z.string().describe('Site to audit') },
    },
    ({ url }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text:
              `Run the audit_site tool on ${url}. Then, for the three fixes worth the most points, ` +
              'write the exact file contents or code changes needed (for example llms.txt, robots.txt rules, ' +
              'AGENTS.md, meta tags), and say where each file goes.',
          },
        },
      ],
    })
  );

  return server;
}

// Stateless Streamable HTTP: a fresh server + transport per request, so it
// runs fine on any host and scales horizontally.
export async function handleMcpHttp(req, res, body) {
  const server = createMcpServer();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  res.on('close', () => {
    transport.close();
    server.close();
  });
  await server.connect(transport);
  await transport.handleRequest(req, res, body);
}
