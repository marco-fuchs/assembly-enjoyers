// The whole backend: one address, /api/chat. GET lists the chats, POST asks the model.
import { readFileSync } from "node:fs";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { Pool } from "pg";
import pkg from "@/package.json";

function setting(name: string) {
  const value = process.env[name];
  if (!value) throw new Error(`The setting ${name} is missing`);
  return value;
}

type Message = { role: string; content: string; name?: string };

// One table: a row is one chat with all its messages.
let pool: Pool | undefined;
async function db(sql: string, values: unknown[] = []) {
  pool ??= new Pool({ connectionString: setting("DATABASE_URL") });
  await pool.query("CREATE TABLE IF NOT EXISTS chats (id SERIAL PRIMARY KEY, title TEXT NOT NULL, messages JSONB NOT NULL)");
  return (await pool.query(sql, values)).rows;
}

// The Claude models people can pick. They are offered only when CLAUDE_API_KEY is set. The first model of the list is the standard one.
const CLAUDE_MODELS = [
  "claude-opus-5-5",   // the smartest
  "claude-sonnet-5-5", // fast and smart
  "claude-haiku-5-5",  // the fastest and cheapest
];
// Haiku has no server-side fallback: for the others, a declined answer is retried on a fallback model
const WITH_FALLBACK = ["claude-opus-5-5", "claude-sonnet-5-5"];
function models() {
  return [setting("LLM_MODEL"), ...(process.env.CLAUDE_API_KEY ? CLAUDE_MODELS : [])];
}

const withNames = (messages: Message[]) =>
  messages.map(({ role, name, content }) => ({ role, content: name ? `${name}: ${content}` : content }));

async function askModel(messages: Message[], model: string) {
  if (!models().includes(model)) throw new Error(`Unknown model ${model}`);
  const prompt = readFileSync(path.join(process.cwd(), "prompt.md"), "utf8");
  if (CLAUDE_MODELS.includes(model)) return askClaude(model, prompt, messages);
  const response = await fetch(`${setting("LLM_BASE_URL")}/chat/completions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${setting("LLM_API_KEY")}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      model,
      reasoning_effort: "none", // answer right away: a small model on a laptop thinks for a minute
      messages: [{ role: "system", content: prompt }, ...withNames(messages)],
    }),
  });
  if (!response.ok) throw new Error(`The model answered with status ${response.status}: ${await response.text()}`);
  return (await response.json()).choices[0].message.content;
}

let claude: Anthropic | undefined;
async function askClaude(model: string, prompt: string, messages: Message[]) {
  claude ??= new Anthropic({ apiKey: setting("CLAUDE_API_KEY") });
  const response = await claude.beta.messages.create({
    model,
    max_tokens: 16000,
    output_config: { effort: "low" }, // a chat answer, not a hard problem: answer quickly and cheaply
    ...(WITH_FALLBACK.includes(model) && {
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default" as const, // if Claude declines, the API retries on a fallback model in the same call
    }),
    system: prompt,
    messages: withNames(messages) as Anthropic.Beta.BetaMessageParam[],
  });
  if (response.stop_reason === "refusal") throw new Error("Claude declined to answer this one");
  return response.content.flatMap((block) => (block.type === "text" ? [block.text] : [])).join("");
}

// Checks the access code, does the work, and writes one log line. Errors go back to the page as plain text.
async function handle(request: Request, work: () => Promise<object>) {
  const started = Date.now();
  let response;
  try {
    response = request.headers.get("X-Access-Code") === setting("ACCESS_CODE")
      ? Response.json(await work())
      : new Response("Wrong access code", { status: 401 });
  } catch (error) {
    response = new Response((error as Error).message, { status: 500 });
  }
  console.log(`${new Date().toISOString()} ${request.method} /api/chat status=${response.status} duration_ms=${Date.now() - started}`);
  return response;
}

export function GET(request: Request) {
  return handle(request, async () => ({
    version: pkg.version,
    models: models(), // what the drop-down on the page shows
    chats: await db("SELECT * FROM chats ORDER BY id DESC"),
  }));
}

// Gets {"id": 2 or null, "name": "...", "message": "...", "model": "..."} and answers with the saved chat.
export function POST(request: Request) {
  return handle(request, async () => {
    const { id, name, message, model } = await request.json();
    const before: Message[] = id ? (await db("SELECT messages FROM chats WHERE id = $1", [id]))[0].messages : [];
    const question = { role: "user", name, content: message };
    const answer = { role: "assistant", content: await askModel([...before, question], model || models()[0]) };
    const added = JSON.stringify([question, answer]);
    const [chat] = id
      ? await db("UPDATE chats SET messages = messages || $2::jsonb WHERE id = $1 RETURNING *", [id, added])
      : await db("INSERT INTO chats (title, messages) VALUES ($1, $2) RETURNING *", [message.slice(0, 60), added]);
    return chat;
  });
}
