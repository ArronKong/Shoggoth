"use strict";
console.error(
  "OPEN_CONNECTOR_RETIRED: OpenConnector build is retired. MCP connector tests: npm run test:mcp-connectors. Original user data and branch history are retained.",
);
process.exitCode = 1;
