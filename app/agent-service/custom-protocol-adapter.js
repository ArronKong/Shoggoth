"use strict";

// Local loopback-only protocol adapter that translates OpenAI Responses API
// requests (wire_api = "responses" required by Codex) into OpenAI Chat
// Completions (`openai-completions`) and Anthropic Messages (`anthropic-messages`).
//
// Security invariants:
// - Binds strictly to 127.0.0.1 on an ephemeral port.
// - Requires a per-process secret token verified with constant-time comparison.
// - Never logs API keys or remote error bodies containing credentials.
// - Propagates client disconnects/cancellations to upstream requests via AbortController.

const crypto = require("node:crypto");
const http = require("node:http");

const ANTHROPIC_API_VERSION = "2023-06-01";
const DEFAULT_ANTHROPIC_MAX_TOKENS = 4096;
const MAX_REQUEST_BYTES = 64 * 1024 * 1024;
const ADAPTER_PROTOCOLS = new Set(["openai-completions", "anthropic-messages"]);

function safeTokenEqual(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const a = Buffer.from(provided, "utf8");
  const b = Buffer.from(expected, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function writeJsonError(res, status, code, message) {
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Cache-Control": "no-store",
  });
  res.end(JSON.stringify({ error: { code, message } }));
}

function writeSseEvent(res, eventType, payload) {
  if (res.destroyed || res.writableEnded) return;
  res.write(`event: ${eventType}\ndata: ${JSON.stringify(payload)}\n\n`);
}

async function readRequestJson(req, limit = MAX_REQUEST_BYTES) {
  const chunks = [];
  let bytes = 0;
  for await (const chunk of req) {
    bytes += chunk.length;
    if (bytes > limit) {
      const err = new Error("Request body too large");
      err.status = 413;
      throw err;
    }
    chunks.push(chunk);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  try {
    return JSON.parse(raw);
  } catch {
    const err = new Error("Invalid JSON request body");
    err.status = 400;
    throw err;
  }
}

function extractTextContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => {
      if (typeof part === "string") return part;
      if (part && typeof part === "object") {
        if (typeof part.text === "string") return part.text;
        if (typeof part.output === "string") return part.output;
      }
      return "";
    })
    .filter(Boolean)
    .join("");
}

function toChatCompletionsContent(content) {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts = [];
  for (const part of content) {
    if (typeof part === "string") {
      parts.push({ type: "text", text: part });
    } else if (part && typeof part === "object") {
      if ((part.type === "input_text" || part.type === "output_text" || part.type === "text") && typeof part.text === "string") {
        parts.push({ type: "text", text: part.text });
      } else if (part.type === "input_image" && typeof part.image_url === "string") {
        parts.push({ type: "image_url", image_url: { url: part.image_url } });
      }
    }
  }
  if (parts.length === 1 && parts[0].type === "text") return parts[0].text;
  return parts.length > 0 ? parts : "";
}

function responsesToChatCompletions(body) {
  const messages = [];
  if (typeof body.instructions === "string" && body.instructions.trim()) {
    messages.push({ role: "system", content: body.instructions });
  }
  const input = body.input;
  if (typeof input === "string") {
    messages.push({ role: "user", content: input });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "function_call") {
        const call = {
          id: item.call_id || item.id || `call_${crypto.randomUUID().slice(0, 8)}`,
          type: "function",
          function: {
            name: String(item.name || ""),
            arguments: typeof item.arguments === "string" ? item.arguments : JSON.stringify(item.arguments ?? {}),
          },
        };
        const prev = messages.at(-1);
        if (prev && prev.role === "assistant" && Array.isArray(prev.tool_calls)) {
          prev.tool_calls.push(call);
        } else {
          messages.push({ role: "assistant", content: null, tool_calls: [call] });
        }
        continue;
      }
      if (item.type === "function_call_output") {
        messages.push({
          role: "tool",
          tool_call_id: String(item.call_id || ""),
          content: typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? ""),
        });
        continue;
      }
      const role = item.role === "developer" ? "system" : (item.role || "user");
      messages.push({ role, content: toChatCompletionsContent(item.content) });
    }
  }

  const payload = {
    model: body.model,
    messages,
    stream: Boolean(body.stream),
  };
  if (typeof body.temperature === "number") payload.temperature = body.temperature;
  if (typeof body.top_p === "number") payload.top_p = body.top_p;
  if (typeof body.max_output_tokens === "number") payload.max_tokens = body.max_output_tokens;
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    const tools = body.tools
      .filter((tool) => tool && tool.type === "function" && typeof tool.name === "string")
      .map((tool) => ({
        type: "function",
        function: {
          name: tool.name,
          ...(tool.description ? { description: tool.description } : {}),
          ...(tool.parameters ? { parameters: tool.parameters } : {}),
        },
      }));
    if (tools.length > 0) payload.tools = tools;
  }
  if (body.tool_choice !== undefined) {
    if (typeof body.tool_choice === "string") {
      payload.tool_choice = body.tool_choice;
    } else if (body.tool_choice && typeof body.tool_choice === "object" && body.tool_choice.type === "function" && body.tool_choice.name) {
      payload.tool_choice = { type: "function", function: { name: body.tool_choice.name } };
    }
  }
  if (payload.stream) {
    payload.stream_options = { include_usage: true };
  }
  return payload;
}

function responsesToAnthropicMessages(body) {
  const systemParts = [];
  if (typeof body.instructions === "string" && body.instructions.trim()) {
    systemParts.push(body.instructions);
  }
  const rawMessages = [];
  const pushMsg = (role, block) => {
    const prev = rawMessages.at(-1);
    if (prev && prev.role === role) {
      prev.content.push(block);
    } else {
      rawMessages.push({ role, content: [block] });
    }
  };

  const input = body.input;
  if (typeof input === "string") {
    pushMsg("user", { type: "text", text: input });
  } else if (Array.isArray(input)) {
    for (const item of input) {
      if (!item || typeof item !== "object") continue;
      if (item.type === "function_call") {
        let parsedInput = {};
        if (typeof item.arguments === "string") {
          try { parsedInput = JSON.parse(item.arguments || "{}"); } catch { parsedInput = {}; }
        } else if (item.arguments && typeof item.arguments === "object") {
          parsedInput = item.arguments;
        }
        pushMsg("assistant", {
          type: "tool_use",
          id: String(item.call_id || item.id || `toolu_${crypto.randomUUID().slice(0, 8)}`),
          name: String(item.name || ""),
          input: parsedInput,
        });
        continue;
      }
      if (item.type === "function_call_output") {
        pushMsg("user", {
          type: "tool_result",
          tool_use_id: String(item.call_id || ""),
          content: typeof item.output === "string" ? item.output : JSON.stringify(item.output ?? ""),
        });
        continue;
      }
      if (item.role === "system" || item.role === "developer") {
        const text = extractTextContent(item.content);
        if (text) systemParts.push(text);
        continue;
      }
      const role = item.role === "assistant" ? "assistant" : "user";
      if (typeof item.content === "string") {
        if (item.content) pushMsg(role, { type: "text", text: item.content });
      } else if (Array.isArray(item.content)) {
        for (const part of item.content) {
          if (typeof part === "string" && part) {
            pushMsg(role, { type: "text", text: part });
          } else if (part && typeof part === "object") {
            if ((part.type === "input_text" || part.type === "output_text" || part.type === "text") && typeof part.text === "string" && part.text) {
              pushMsg(role, { type: "text", text: part.text });
            } else if (part.type === "input_image" && typeof part.image_url === "string") {
              const dataMatch = /^data:([^;]+);base64,(.+)$/u.exec(part.image_url);
              if (dataMatch) {
                pushMsg(role, {
                  type: "image",
                  source: { type: "base64", media_type: dataMatch[1], data: dataMatch[2] },
                });
              }
            }
          }
        }
      }
    }
  }

  const payload = {
    model: body.model,
    max_tokens: typeof body.max_output_tokens === "number" && body.max_output_tokens > 0
      ? body.max_output_tokens
      : DEFAULT_ANTHROPIC_MAX_TOKENS,
    messages: rawMessages,
    stream: Boolean(body.stream),
  };
  if (systemParts.length > 0) payload.system = systemParts.join("\n\n");
  if (typeof body.temperature === "number") payload.temperature = body.temperature;
  if (typeof body.top_p === "number") payload.top_p = body.top_p;
  if (Array.isArray(body.tools) && body.tools.length > 0) {
    const tools = body.tools
      .filter((tool) => tool && tool.type === "function" && typeof tool.name === "string")
      .map((tool) => ({
        name: tool.name,
        ...(tool.description ? { description: tool.description } : {}),
        input_schema: tool.parameters || { type: "object", properties: {} },
      }));
    if (tools.length > 0) payload.tools = tools;
  }
  if (body.tool_choice !== undefined) {
    if (body.tool_choice === "auto") payload.tool_choice = { type: "auto" };
    else if (body.tool_choice === "required") payload.tool_choice = { type: "any" };
    else if (body.tool_choice && typeof body.tool_choice === "object" && body.tool_choice.type === "function" && body.tool_choice.name) {
      payload.tool_choice = { type: "tool", name: body.tool_choice.name };
    }
  }
  return payload;
}

function buildResponsesObject({ id, model, output, usage, status = "completed" }) {
  return {
    id,
    object: "response",
    created_at: Math.floor(Date.now() / 1000),
    status,
    model,
    output,
    usage: {
      input_tokens: usage?.input_tokens ?? 0,
      output_tokens: usage?.output_tokens ?? 0,
      total_tokens: (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0),
    },
  };
}

function chatCompletionsToResponsesJson(data, fallbackModel) {
  const responseId = data?.id ? `resp_${data.id}` : `resp_${crypto.randomUUID().slice(0, 12)}`;
  const choice = Array.isArray(data?.choices) ? data.choices[0] : null;
  const message = choice?.message || {};
  const output = [];
  if (typeof message.content === "string" && message.content.length > 0) {
    output.push({
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [{ type: "output_text", text: message.content, annotations: [] }],
    });
  }
  if (Array.isArray(message.tool_calls)) {
    for (const call of message.tool_calls) {
      output.push({
        id: `fc_${crypto.randomUUID().slice(0, 12)}`,
        type: "function_call",
        status: "completed",
        call_id: call.id || `call_${crypto.randomUUID().slice(0, 8)}`,
        name: call.function?.name || "",
        arguments: typeof call.function?.arguments === "string"
          ? call.function.arguments
          : JSON.stringify(call.function?.arguments ?? {}),
      });
    }
  }
  const usage = data?.usage ? {
    input_tokens: data.usage.prompt_tokens ?? 0,
    output_tokens: data.usage.completion_tokens ?? 0,
  } : undefined;
  return buildResponsesObject({ id: responseId, model: data?.model || fallbackModel, output, usage });
}

function anthropicToResponsesJson(data, fallbackModel) {
  const responseId = data?.id ? `resp_${data.id}` : `resp_${crypto.randomUUID().slice(0, 12)}`;
  const output = [];
  const textParts = [];
  if (Array.isArray(data?.content)) {
    for (const block of data.content) {
      if (block?.type === "text" && typeof block.text === "string") {
        textParts.push({ type: "output_text", text: block.text, annotations: [] });
      } else if (block?.type === "tool_use") {
        output.push({
          id: `fc_${crypto.randomUUID().slice(0, 12)}`,
          type: "function_call",
          status: "completed",
          call_id: block.id || `call_${crypto.randomUUID().slice(0, 8)}`,
          name: block.name || "",
          arguments: JSON.stringify(block.input ?? {}),
        });
      }
    }
  }
  if (textParts.length > 0) {
    output.unshift({
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      type: "message",
      status: "completed",
      role: "assistant",
      content: textParts,
    });
  }
  const usage = data?.usage ? {
    input_tokens: data.usage.input_tokens ?? 0,
    output_tokens: data.usage.output_tokens ?? 0,
  } : undefined;
  return buildResponsesObject({ id: responseId, model: data?.model || fallbackModel, output, usage });
}

async function* iterSseEvents(body) {
  const decoder = new TextDecoder();
  let buffer = "";
  let eventName = null;
  let dataLines = [];

  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    let idx;
    while ((idx = buffer.indexOf("\n")) !== -1) {
      const line = buffer.slice(0, idx).replace(/\r$/u, "");
      buffer = buffer.slice(idx + 1);
      if (line === "") {
        if (dataLines.length > 0) {
          yield { event: eventName, data: dataLines.join("\n") };
          eventName = null;
          dataLines = [];
        }
        continue;
      }
      if (line.startsWith(":")) continue;
      if (line.startsWith("event:")) {
        eventName = line.slice(6).trim();
      } else if (line.startsWith("data:")) {
        dataLines.push(line.slice(5).trimStart());
      }
    }
  }
  if (dataLines.length > 0) {
    yield { event: eventName, data: dataLines.join("\n") };
  }
}

async function streamChatCompletionsToResponses(upstreamRes, res, fallbackModel) {
  const responseId = `resp_${crypto.randomUUID().slice(0, 12)}`;
  const createdBase = buildResponsesObject({ id: responseId, model: fallbackModel, output: [], status: "in_progress" });
  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });
  writeSseEvent(res, "response.created", { type: "response.created", response: createdBase });
  writeSseEvent(res, "response.in_progress", { type: "response.in_progress", response: createdBase });

  let model = fallbackModel;
  let usage = { input_tokens: 0, output_tokens: 0 };
  let messageItemId = null;
  let messageOutputIndex = null;
  let messageText = "";
  let nextOutputIndex = 0;
  const toolCalls = new Map();
  const outputItems = [];

  for await (const sse of iterSseEvents(upstreamRes.body)) {
    if (res.destroyed || res.writableEnded) break;
    if (sse.data === "[DONE]") break;
    let parsed;
    try { parsed = JSON.parse(sse.data); } catch { continue; }
    if (parsed.model) model = parsed.model;
    if (parsed.usage) {
      usage = {
        input_tokens: parsed.usage.prompt_tokens ?? usage.input_tokens,
        output_tokens: parsed.usage.completion_tokens ?? usage.output_tokens,
      };
    }
    const delta = parsed.choices?.[0]?.delta;
    if (!delta) continue;

    if (typeof delta.content === "string" && delta.content.length > 0) {
      if (messageItemId === null) {
        messageItemId = `msg_${crypto.randomUUID().slice(0, 12)}`;
        messageOutputIndex = nextOutputIndex++;
        writeSseEvent(res, "response.output_item.added", {
          type: "response.output_item.added",
          output_index: messageOutputIndex,
          item: { id: messageItemId, type: "message", status: "in_progress", role: "assistant", content: [] },
        });
        writeSseEvent(res, "response.content_part.added", {
          type: "response.content_part.added",
          item_id: messageItemId,
          output_index: messageOutputIndex,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        });
      }
      messageText += delta.content;
      writeSseEvent(res, "response.output_text.delta", {
        type: "response.output_text.delta",
        item_id: messageItemId,
        output_index: messageOutputIndex,
        content_index: 0,
        delta: delta.content,
      });
    }

    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const index = tc.index ?? 0;
        let state = toolCalls.get(index);
        if (!state) {
          const itemId = `fc_${crypto.randomUUID().slice(0, 12)}`;
          const outputIndex = nextOutputIndex++;
          state = {
            itemId,
            outputIndex,
            callId: tc.id || `call_${crypto.randomUUID().slice(0, 8)}`,
            name: tc.function?.name || "",
            arguments: "",
          };
          toolCalls.set(index, state);
          writeSseEvent(res, "response.output_item.added", {
            type: "response.output_item.added",
            output_index: outputIndex,
            item: {
              id: itemId,
              type: "function_call",
              status: "in_progress",
              call_id: state.callId,
              name: state.name,
              arguments: "",
            },
          });
        } else {
          if (tc.id) state.callId = tc.id;
          if (tc.function?.name) state.name += tc.function.name;
        }
        if (typeof tc.function?.arguments === "string" && tc.function.arguments.length > 0) {
          state.arguments += tc.function.arguments;
          writeSseEvent(res, "response.function_call_arguments.delta", {
            type: "response.function_call_arguments.delta",
            item_id: state.itemId,
            output_index: state.outputIndex,
            delta: tc.function.arguments,
          });
        }
      }
    }
  }

  if (messageItemId !== null) {
    const donePart = { type: "output_text", text: messageText, annotations: [] };
    const doneItem = {
      id: messageItemId,
      type: "message",
      status: "completed",
      role: "assistant",
      content: [donePart],
    };
    writeSseEvent(res, "response.output_text.done", {
      type: "response.output_text.done",
      item_id: messageItemId,
      output_index: messageOutputIndex,
      content_index: 0,
      text: messageText,
    });
    writeSseEvent(res, "response.content_part.done", {
      type: "response.content_part.done",
      item_id: messageItemId,
      output_index: messageOutputIndex,
      content_index: 0,
      part: donePart,
    });
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: messageOutputIndex,
      item: doneItem,
    });
    outputItems.push({ index: messageOutputIndex, item: doneItem });
  }

  for (const state of toolCalls.values()) {
    const doneItem = {
      id: state.itemId,
      type: "function_call",
      status: "completed",
      call_id: state.callId,
      name: state.name,
      arguments: state.arguments,
    };
    writeSseEvent(res, "response.function_call_arguments.done", {
      type: "response.function_call_arguments.done",
      item_id: state.itemId,
      output_index: state.outputIndex,
      arguments: state.arguments,
    });
    writeSseEvent(res, "response.output_item.done", {
      type: "response.output_item.done",
      output_index: state.outputIndex,
      item: doneItem,
    });
    outputItems.push({ index: state.outputIndex, item: doneItem });
  }

  outputItems.sort((a, b) => a.index - b.index);
  const completed = buildResponsesObject({
    id: responseId,
    model,
    output: outputItems.map((entry) => entry.item),
    usage,
    status: "completed",
  });
  writeSseEvent(res, "response.completed", { type: "response.completed", response: completed });
  res.end();
}

async function streamAnthropicToResponses(upstreamRes, res, fallbackModel) {
  let responseId = `resp_${crypto.randomUUID().slice(0, 12)}`;
  let model = fallbackModel;
  let usage = { input_tokens: 0, output_tokens: 0 };
  let createdSent = false;
  let nextOutputIndex = 0;
  const blocks = new Map();
  const outputItems = [];

  res.writeHead(200, {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-store",
    Connection: "keep-alive",
  });

  const ensureCreated = () => {
    if (createdSent) return;
    createdSent = true;
    const base = buildResponsesObject({ id: responseId, model, output: [], usage, status: "in_progress" });
    writeSseEvent(res, "response.created", { type: "response.created", response: base });
    writeSseEvent(res, "response.in_progress", { type: "response.in_progress", response: base });
  };

  for await (const sse of iterSseEvents(upstreamRes.body)) {
    if (res.destroyed || res.writableEnded) break;
    let parsed;
    try { parsed = JSON.parse(sse.data); } catch { continue; }
    const type = parsed.type || sse.event;

    if (type === "message_start") {
      if (parsed.message?.id) responseId = `resp_${parsed.message.id}`;
      if (parsed.message?.model) model = parsed.message.model;
      if (parsed.message?.usage) {
        usage.input_tokens = parsed.message.usage.input_tokens ?? usage.input_tokens;
        usage.output_tokens = parsed.message.usage.output_tokens ?? usage.output_tokens;
      }
      ensureCreated();
    } else if (type === "content_block_start") {
      ensureCreated();
      const idx = parsed.index ?? blocks.size;
      const block = parsed.content_block || {};
      if (block.type === "text") {
        const itemId = `msg_${crypto.randomUUID().slice(0, 12)}`;
        const outputIndex = nextOutputIndex++;
        blocks.set(idx, { kind: "text", itemId, outputIndex, text: block.text || "" });
        writeSseEvent(res, "response.output_item.added", {
          type: "response.output_item.added",
          output_index: outputIndex,
          item: { id: itemId, type: "message", status: "in_progress", role: "assistant", content: [] },
        });
        writeSseEvent(res, "response.content_part.added", {
          type: "response.content_part.added",
          item_id: itemId,
          output_index: outputIndex,
          content_index: 0,
          part: { type: "output_text", text: "", annotations: [] },
        });
      } else if (block.type === "tool_use") {
        const itemId = `fc_${crypto.randomUUID().slice(0, 12)}`;
        const outputIndex = nextOutputIndex++;
        const callId = block.id || `call_${crypto.randomUUID().slice(0, 8)}`;
        const name = block.name || "";
        blocks.set(idx, { kind: "tool_use", itemId, outputIndex, callId, name, arguments: "" });
        writeSseEvent(res, "response.output_item.added", {
          type: "response.output_item.added",
          output_index: outputIndex,
          item: {
            id: itemId,
            type: "function_call",
            status: "in_progress",
            call_id: callId,
            name,
            arguments: "",
          },
        });
      }
    } else if (type === "content_block_delta") {
      const state = blocks.get(parsed.index);
      const delta = parsed.delta || {};
      if (state?.kind === "text" && delta.type === "text_delta" && typeof delta.text === "string") {
        state.text += delta.text;
        writeSseEvent(res, "response.output_text.delta", {
          type: "response.output_text.delta",
          item_id: state.itemId,
          output_index: state.outputIndex,
          content_index: 0,
          delta: delta.text,
        });
      } else if (state?.kind === "tool_use" && delta.type === "input_json_delta" && typeof delta.partial_json === "string") {
        state.arguments += delta.partial_json;
        writeSseEvent(res, "response.function_call_arguments.delta", {
          type: "response.function_call_arguments.delta",
          item_id: state.itemId,
          output_index: state.outputIndex,
          delta: delta.partial_json,
        });
      }
    } else if (type === "content_block_stop") {
      const state = blocks.get(parsed.index);
      if (!state) continue;
      if (state.kind === "text") {
        const donePart = { type: "output_text", text: state.text, annotations: [] };
        const doneItem = {
          id: state.itemId,
          type: "message",
          status: "completed",
          role: "assistant",
          content: [donePart],
        };
        writeSseEvent(res, "response.output_text.done", {
          type: "response.output_text.done",
          item_id: state.itemId,
          output_index: state.outputIndex,
          content_index: 0,
          text: state.text,
        });
        writeSseEvent(res, "response.content_part.done", {
          type: "response.content_part.done",
          item_id: state.itemId,
          output_index: state.outputIndex,
          content_index: 0,
          part: donePart,
        });
        writeSseEvent(res, "response.output_item.done", {
          type: "response.output_item.done",
          output_index: state.outputIndex,
          item: doneItem,
        });
        outputItems.push({ index: state.outputIndex, item: doneItem });
      } else if (state.kind === "tool_use") {
        const doneItem = {
          id: state.itemId,
          type: "function_call",
          status: "completed",
          call_id: state.callId,
          name: state.name,
          arguments: state.arguments || "{}",
        };
        writeSseEvent(res, "response.function_call_arguments.done", {
          type: "response.function_call_arguments.done",
          item_id: state.itemId,
          output_index: state.outputIndex,
          arguments: doneItem.arguments,
        });
        writeSseEvent(res, "response.output_item.done", {
          type: "response.output_item.done",
          output_index: state.outputIndex,
          item: doneItem,
        });
        outputItems.push({ index: state.outputIndex, item: doneItem });
      }
    } else if (type === "message_delta") {
      if (parsed.usage?.output_tokens !== undefined) {
        usage.output_tokens = parsed.usage.output_tokens;
      }
    }
  }

  ensureCreated();
  outputItems.sort((a, b) => a.index - b.index);
  const completed = buildResponsesObject({
    id: responseId,
    model,
    output: outputItems.map((entry) => entry.item),
    usage,
    status: "completed",
  });
  writeSseEvent(res, "response.completed", { type: "response.completed", response: completed });
  res.end();
}

class CustomProtocolAdapter {
  constructor(options = {}) {
    this.request = options.request || globalThis.fetch;
    this.token = options.token || crypto.randomBytes(32).toString("hex");
    this.routes = new Map();
    this.inflight = new Set();
    this.server = null;
    this.port = null;
    this.starting = null;
    this.closed = false;
  }

  async open() {
    if (this.closed) throw new Error("CustomProtocolAdapter is closed");
    if (this.server?.listening) return this;
    if (!this.starting) {
      this.starting = new Promise((resolve, reject) => {
        const server = http.createServer({ maxHeaderSize: 32 * 1024 }, (req, res) => {
          void this.#handle(req, res).catch((err) => {
            if (res.destroyed || res.writableEnded) return;
            if (res.headersSent) { res.destroy(); return; }
            const status = Number.isInteger(err?.status) ? err.status : 502;
            writeJsonError(res, status, "PROTOCOL_ADAPTER_ERROR", "Upstream request failed");
          });
        });
        server.once("error", (err) => {
          this.starting = null;
          reject(err);
        });
        server.listen(0, "127.0.0.1", () => {
          this.server = server;
          this.port = server.address().port;
          resolve(this);
        });
      });
    }
    return this.starting;
  }

  async close() {
    this.closed = true;
    for (const controller of this.inflight) controller.abort();
    this.inflight.clear();
    this.routes.clear();
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    this.port = null;
    this.starting = null;
    await new Promise((resolve) => server.close(() => resolve()));
  }

  registerRoute({ routeId, api, baseUrl, apiKey = "", headers = null }) {
    if (!this.server?.listening || !this.port) {
      throw new Error("CustomProtocolAdapter must be opened before registering routes");
    }
    if (!ADAPTER_PROTOCOLS.has(api)) {
      throw new Error(`Unsupported adapter protocol: ${api}`);
    }
    const id = routeId || crypto.randomUUID().replace(/-/gu, "");
    const cleanRoot = String(baseUrl).replace(/\/+$/u, "");
    this.routes.set(id, {
      api,
      baseUrl: cleanRoot,
      apiKey: typeof apiKey === "string" ? apiKey : "",
      headers: headers && typeof headers === "object" ? { ...headers } : null,
    });
    return {
      routeId: id,
      baseUrl: `http://127.0.0.1:${this.port}/p/${id}/v1`,
      token: this.token,
    };
  }

  removeRoute(routeId) {
    this.routes.delete(routeId);
  }

  async #handle(req, res) {
    const authHeader = req.headers.authorization || "";
    const providedToken = authHeader.startsWith("Bearer ") ? authHeader.slice(7) : "";
    if (!safeTokenEqual(providedToken, this.token)) {
      writeJsonError(res, 401, "UNAUTHORIZED", "Invalid adapter token");
      return;
    }

    const match = /^\/p\/([A-Za-z0-9._-]+)\/v1\/responses\/?$/u.exec(req.url || "");
    if (req.method !== "POST" || !match) {
      writeJsonError(res, 404, "NOT_FOUND", "Unknown adapter endpoint");
      return;
    }
    const route = this.routes.get(match[1]);
    if (!route) {
      writeJsonError(res, 404, "ROUTE_NOT_FOUND", "Adapter route not found");
      return;
    }

    const body = await readRequestJson(req);
    const controller = new AbortController();
    this.inflight.add(controller);
    const onClose = () => {
      if (!res.writableEnded) controller.abort();
    };
    req.once("aborted", onClose);
    res.once("close", onClose);

    try {
      const isAnthropic = route.api === "anthropic-messages";
      const targetUrl = isAnthropic
        ? `${route.baseUrl}/messages`
        : `${route.baseUrl}/chat/completions`;
      const upstreamBody = isAnthropic
        ? responsesToAnthropicMessages(body)
        : responsesToChatCompletions(body);
      const upstreamHeaders = {
        "content-type": "application/json",
        accept: body.stream ? "text/event-stream" : "application/json",
        ...route.headers,
        ...(isAnthropic
          ? {
              "anthropic-version": route.headers?.["anthropic-version"] || ANTHROPIC_API_VERSION,
              ...(route.apiKey ? { "x-api-key": route.apiKey } : {}),
            }
          : route.apiKey ? { authorization: `Bearer ${route.apiKey}` } : {}),
      };

      const upstreamRes = await this.request(targetUrl, {
        method: "POST",
        headers: upstreamHeaders,
        body: JSON.stringify(upstreamBody),
        redirect: "manual",
        signal: controller.signal,
      });

      if (!upstreamRes.ok) {
        // Never forward raw upstream error bodies that may echo credentials.
        await upstreamRes.body?.cancel().catch(() => {});
        const safeStatus = upstreamRes.status >= 400 && upstreamRes.status < 600 ? upstreamRes.status : 502;
        writeJsonError(res, safeStatus, "UPSTREAM_ERROR", `Upstream provider returned HTTP ${upstreamRes.status}`);
        return;
      }

      if (body.stream) {
        if (isAnthropic) {
          await streamAnthropicToResponses(upstreamRes, res, body.model);
        } else {
          await streamChatCompletionsToResponses(upstreamRes, res, body.model);
        }
        return;
      }

      const data = await upstreamRes.json();
      const translated = isAnthropic
        ? anthropicToResponsesJson(data, body.model)
        : chatCompletionsToResponsesJson(data, body.model);
      res.writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      });
      res.end(JSON.stringify(translated));
    } finally {
      req.off("aborted", onClose);
      res.off("close", onClose);
      this.inflight.delete(controller);
    }
  }
}

module.exports = {
  ADAPTER_PROTOCOLS,
  ANTHROPIC_API_VERSION,
  CustomProtocolAdapter,
  anthropicToResponsesJson,
  chatCompletionsToResponsesJson,
  responsesToAnthropicMessages,
  responsesToChatCompletions,
};
