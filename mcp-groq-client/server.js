import express from "express";
import cors from "cors";
import Groq from "groq-sdk";
import dotenv from "dotenv";
import { createClient } from "redis";
import { v4 as uuidv4 } from "uuid";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

import { HarnessAgent } from "./agent.js";

dotenv.config();

const app = express();
app.use(express.json());
app.use(cors());

/* REDIS CLIENT */

const redisClient = createClient();
redisClient.on("error", (err) => console.error("Redis Client Error", err));
await redisClient.connect();
console.log("Connected to Redis");

/* GROQ CLIENT */

const groq = new Groq({
  apiKey: process.env.GROQ_API_KEY
});

/* MCP CLIENT */

const mcpClient = new Client(
  {
    name: "groq-local-client",
    version: "1.0.0"
  },
  {
    capabilities: {}
  }
);

/* TABLE SCHEMA CACHE */

let tableSchemaText = "";

/* CONNECT MCP SERVER & FETCH SCHEMA */

async function connectMCP() {
  const __dirname = path.dirname(fileURLToPath(import.meta.url));
  const serverPath =
    process.env.MCP_SERVER_PATH ||
    path.resolve(__dirname, "../roof-crm-mcp-server/server.js");

  const transport = new StdioClientTransport({
    command: "node",
    args: [serverPath],
    env: process.env
  });

  await mcpClient.connect(transport);
  console.log("Connected to MCP server");

  // Fetch table schema on startup and cache it
  try {
    const schemaResult = await mcpClient.callTool({
      name: "get_table_schema",
      arguments: {}
    });

    if (schemaResult.content && schemaResult.content[0]?.text) {
      const schema = JSON.parse(schemaResult.content[0].text);
      tableSchemaText = formatSchemaForPrompt(schema);
      console.log("Table schema loaded:\n", tableSchemaText);
    }
  } catch (err) {
    console.error("Failed to fetch table schema:", err.message);
  }
}

function formatSchemaForPrompt(schema) {
  const colList = schema.columns.map((col) => col.name).join(", ");
  return `Table: ${schema.table} | Columns: ${colList}`;
}

connectMCP().catch(console.error);

/* AGENT CONFIG */

const MAX_AGENT_STEPS = 8;

/* CHAT ENDPOINT */

app.post("/api/chat", async (req, res) => {
  const { prompt, threadId = uuidv4() } = req.body;

  try {
    const toolList = await mcpClient.listTools();

    /* NORMALIZE TOOL SCHEMA */

    const groqTools = toolList.tools.map((tool) => ({
      type: "function",
      function: {
        name: tool.name,
        description: tool.description || "",
        parameters: {
          type: "object",
          properties: tool.inputSchema?.properties || {},
          required: tool.inputSchema?.required || [],
          additionalProperties: false
        }
      }
    }));

    console.log("Tools:", JSON.stringify(groqTools, null, 2));

    /* BUILD SYSTEM PROMPT WITH SCHEMA FROM REDIS */

    const schemaKey = `schema:${threadId}`;
    let currentSchema = await redisClient.get(schemaKey);

    if (!currentSchema) {
      if (tableSchemaText) {
        await redisClient.set(schemaKey, tableSchemaText);
        currentSchema = tableSchemaText;
      } else {
        currentSchema = "No schema available.";
      }
    }

    const systemPrompt = `You are an AI assistant with database tools. Call tools when needed. Never simulate tool execution.
When you receive tool data, provide ONLY a concise summary — the frontend renders raw data.
SCHEMA: ${currentSchema}
RULES: 
1. Use exact column names from the schema. On error, retry with corrected SQL.
2. ALWAYS write precise SQL to get only the exact data needed (e.g., use ORDER BY ... LIMIT 1 for "highest", use WHERE for filtering).
3. NEVER run SELECT * or fetch the entire table unnecessarily. Let SQL do the analytical work.
4. Execute ONLY the single most efficient query needed to answer the user. Do not do exploratory queries.`;

    const messages = [
      {
        role: "system",
        content: systemPrompt
      }
    ];

    /* FETCH CONVERSATION HISTORY FROM REDIS */

    const chatKey = `chat:${threadId}`;
    const historyData = await redisClient.lRange(chatKey, 0, -1);
    const historyMessages = historyData.map(msg => JSON.parse(msg));

    if (historyMessages.length > 0) {
      messages.push(...historyMessages);
    }

    messages.push({
      role: "user",
      content: prompt
    });

    /* RUN THE AGENT HARNESS */

    const agent = new HarnessAgent({
      llm: groq,
      tools: groqTools,
      callTool: (call) => mcpClient.callTool(call),
      model: "llama-3.3-70b-versatile",
      maxSteps: MAX_AGENT_STEPS,
      onStep: (s) => console.log("[trace]", JSON.stringify(s))
    });

    const { reply, rawData, steps, stoppedReason } = await agent.run(messages);
    console.log(`Agent finished in ${steps} step(s) (${stoppedReason}).`);

    /* PERSIST CONVERSATION (last 5 pairs = 10 messages) */

    await redisClient.rPush(chatKey, JSON.stringify({ role: "user", content: prompt }));
    await redisClient.rPush(chatKey, JSON.stringify({ role: "assistant", content: reply }));

    const listLen = await redisClient.lLen(chatKey);
    if (listLen > 10) {
      await redisClient.lTrim(chatKey, listLen - 10, -1);
    }
    await redisClient.expire(chatKey, 3600); // 1 hour TTL

    return res.json({
      reply,
      threadId,
      rawData: rawData.length > 0 ? rawData : null
    });
  } catch (error) {
    console.error("Chat error:", error);

    res.status(500).json({
      error: error.message
    });
  }
});

/* START SERVER */

const PORT = 3001;

app.listen(PORT, () => {
  console.log(`Backend running on http://localhost:${PORT}`);
});