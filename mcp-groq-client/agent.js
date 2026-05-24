/*
 * HARNESS AGENT
 *
 * A minimal agentic harness around an LLM + tool executor.
 *
 * It runs a genuine think -> act -> observe loop:
 *   1. Ask the LLM what to do next (given the running message history).
 *   2. If the LLM returns tool calls, execute them and feed the
 *      observations back into the history.
 *   3. If the LLM returns no tool calls, the task is done -> return.
 *   4. If we hit the step ceiling, force one final tool-less call so the
 *      model has to commit to an answer instead of looping forever.
 *
 * Unlike a fixed "call the model N times" loop, the agent keeps going as
 * long as the model keeps asking to use tools, bounded only by maxSteps as
 * a runaway safety guard.
 */

const DEFAULTS = {
  model: "llama-3.3-70b-versatile",
  maxSteps: 8,
  maxToolResultChars: 2000,
  temperature: 0
};

function truncate(text, max) {
  if (text.length <= max) return text;
  return text.slice(0, max) + "\n... (truncated, " + text.length + " total chars)";
}

export class HarnessAgent {
  /*
   * @param {object} opts
   * @param {object} opts.llm          Groq (or OpenAI-compatible) client.
   * @param {Array}  opts.tools        Tool schemas in OpenAI/Groq format.
   * @param {Function} opts.callTool   async ({ name, arguments }) => mcp result.
   * @param {string} [opts.model]
   * @param {number} [opts.maxSteps]
   * @param {Function} [opts.onStep]   Observability hook, called per step.
   */
  constructor(opts) {
    this.llm = opts.llm;
    this.tools = opts.tools || [];
    this.callTool = opts.callTool;
    this.model = opts.model || DEFAULTS.model;
    this.maxSteps = opts.maxSteps || DEFAULTS.maxSteps;
    this.maxToolResultChars = opts.maxToolResultChars || DEFAULTS.maxToolResultChars;
    this.temperature = opts.temperature ?? DEFAULTS.temperature;
    this.onStep = opts.onStep || (() => {});
  }

  /*
   * Run the agent loop to completion.
   *
   * @param {Array} messages  Seed conversation (system + history + user).
   * @returns {{ reply: string, rawData: Array, steps: number, messages: Array, stoppedReason: string }}
   */
  async run(messages) {
    const rawData = [];
    let step = 0;

    /* THE HARNESS LOOP */
    while (step < this.maxSteps) {
      step++;
      console.log(`\n--- Agent step ${step}/${this.maxSteps} ---`);

      const response = await this.llm.chat.completions.create({
        model: this.model,
        messages,
        tools: this.tools,
        tool_choice: "auto",
        temperature: this.temperature
      });

      const message = response.choices[0].message;

      /* NO TOOL CALLS -> the agent considers itself done. */
      if (!message.tool_calls || message.tool_calls.length === 0) {
        this.onStep({ step, type: "final", content: message.content });
        return {
          reply: message.content,
          rawData,
          steps: step,
          messages,
          stoppedReason: "completed"
        };
      }

      /* TOOL CALLS -> act, then observe. */
      messages.push(message);

      for (const toolCall of message.tool_calls) {
        const toolName = toolCall.function.name;

        let args = {};
        try {
          args = JSON.parse(toolCall.function.arguments);
        } catch {
          console.warn("Argument parsing failed for", toolName);
        }

        this.onStep({ step, type: "action", tool: toolName, args });
        console.log("Executing tool:", toolName, args);

        const observation = await this.#executeTool(toolCall, toolName, args, rawData);
        messages.push(observation);
      }
    }

    /* STEP CEILING HIT -> force a tool-less final answer. */
    console.log("Max steps reached; forcing final answer without tools.");
    const finalResponse = await this.llm.chat.completions.create({
      model: this.model,
      messages
    });
    const reply = finalResponse.choices[0].message.content;
    this.onStep({ step, type: "final", content: reply, forced: true });

    return {
      reply,
      rawData,
      steps: step,
      messages,
      stoppedReason: "max_steps"
    };
  }

  /* Execute one tool call and return the `tool` message to feed back. */
  async #executeTool(toolCall, toolName, args, rawData) {
    try {
      const result = await this.callTool({ name: toolName, arguments: args });

      if (result.isError) {
        console.log("Tool returned error:", result.content?.[0]?.text);
        this.onStep({ step: "tool", type: "observation", tool: toolName, isError: true });
      } else {
        let parsed = result.content;
        try {
          if (result.content?.[0]?.text) {
            parsed = JSON.parse(result.content[0].text);
          }
        } catch { /* keep raw content */ }
        rawData.push({ tool: toolName, data: parsed });
        this.onStep({ step: "tool", type: "observation", tool: toolName, isError: false });
      }

      return {
        role: "tool",
        tool_call_id: toolCall.id,
        name: toolName,
        content: truncate(JSON.stringify(result.content), this.maxToolResultChars)
      };
    } catch (err) {
      /* Surface the error to the model so it can self-correct next step. */
      console.error("Tool execution threw:", err.message);
      this.onStep({ step: "tool", type: "observation", tool: toolName, threw: err.message });
      return {
        role: "tool",
        tool_call_id: toolCall.id,
        name: toolName,
        content: JSON.stringify([{
          type: "text",
          text: `Error: ${err.message}. Check the column names against the schema and retry with a corrected query.`
        }])
      };
    }
  }
}
