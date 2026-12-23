#!/usr/bin/env node
// Local MCP entry: Claude Desktop, Claude Code, Cursor etc. launch this as a subprocess.
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createMcpServer } from './mcp.js';

const server = createMcpServer();
await server.connect(new StdioServerTransport());
// stdout is the protocol channel; log to stderr only.
console.error('legible MCP server running on stdio');
