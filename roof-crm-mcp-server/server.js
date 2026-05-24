import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  ListToolsRequestSchema,
  CallToolRequestSchema
} from "@modelcontextprotocol/sdk/types.js";

import { searchLeads } from "./tools/search_leads.js";
import { analyzeLeads } from "./tools/analyze_leads.js";
import { getTableSchema } from "./tools/get_table_schema.js";

const server = new Server(
  {
    name: "roof-crm-mcp",
    version: "1.0.0"
  },
  {
    capabilities: {
      tools: {}
    }
  }
);

/* LIST AVAILABLE TOOLS */

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "search_leads",
        description:
          "Search the roof_damage_crm_demo table using optional filters such as city, state or damage type.",
        inputSchema: {
          type: "object",
          properties: {
            city: {
              type: "string",
              description: "City name"
            },
            state: {
              type: "string",
              description: "2-letter state code such as TX, FL, AZ"
            },
            damage_type: {
              type: "string",
              description: "Type of roof damage"
            }
          },
          required: []
        }
      },
      {
        name: "analyze_leads",
        description:
          "Execute SQL SELECT queries to analyze the roof_damage_crm_demo table.",
        inputSchema: {
          type: "object",
          properties: {
            sql_query: {
              type: "string",
              description: "SQL SELECT query"
            }
          },
          required: ["sql_query"]
        }
      },
      {
        name: "get_table_schema",
        description:
          "Get the column names, data types, and structure of a database table. Use this to discover the exact column names before writing SQL queries.",
        inputSchema: {
          type: "object",
          properties: {
            table_name: {
              type: "string",
              description: "Name of the table (defaults to roof_damage_crm_demo)"
            }
          },
          required: []
        }
      }
    ]
  };
});

/* TOOL EXECUTION */

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    if (name === "search_leads") {
      const result = await searchLeads(args || {});
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    }

    if (name === "analyze_leads") {
      const result = await analyzeLeads(args || {});
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    }

    if (name === "get_table_schema") {
      const result = await getTableSchema(args || {});
      return {
        content: [
          {
            type: "text",
            text: JSON.stringify(result, null, 2)
          }
        ]
      };
    }

    throw new Error("Unknown tool requested");
  } catch (error) {
    console.error("Tool execution failed:", error);

    return {
      isError: true,
      content: [
        {
          type: "text",
          text: error.message
        }
      ]
    };
  }
});

/* START MCP SERVER */

const transport = new StdioServerTransport();

await server.connect(transport);

console.error("MCP server running");