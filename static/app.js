// The whole frontend: the door that asks for the access code, the list of chats, and the chat itself.
const NAME = "Goofy Bot"; // the bot's name

let data = null;   // {version, models, chats} from the backend. null: still at the door. The first model is the standard one
let chatId = null; // null: a new chat. Comes from the address, for example /#12
let model = "";    // the model chosen in the drop-down
let waiting = "";  // the question that the model is answering
let error = "";
let timer;

const $ = (id) => document.getElementById(id);

// Makes an element: el("div", "message user", child, "text", ...)
function el(tag, className, ...children) {
  const element = document.createElement(tag);
  if (className) element.className = className;
  element.append(...children);
  return element;
}

function logo(size) {
  const img = el("img");
  Object.assign(img, { src: "/icon.svg", width: size, height: size, alt: "" });
  return img;
}

async function api(method, body) {
  const response = await fetch("/api/chat", { method, body: JSON.stringify(body), headers: { "X-Access-Code": localStorage.code } });
  if (!response.ok) throw new Error(await response.text());
  return response.json();
}

function enter(event) {
  event.preventDefault();
  localStorage.name = $("name").value;
  localStorage.code = $("code").value;
  error = "";
  load();
}

function leave() {
  delete localStorage.code;
  location.reload();
}

async function load() {
  try {
    data = await api("GET");
    model ||= data.models[0];
    timer ??= setInterval(load, 3000); // ask for news every three seconds
  } catch (e) {
    error = e.message;
  }
  render();
}

async function send(event) {
  event.preventDefault();
  const message = $("draft").value.trim();
  if (!message || waiting) return;
  error = "";
  $("draft").value = "";
  waiting = message;
  render();
  try {
    const chat = await api("POST", { id: chatId, name: localStorage.name, message, model });
    await load();
    location.hash = String(chat.id);
  } catch (e) {
    $("draft").value = message;
    error = e.message;
  }
  waiting = "";
  render();
}

// Draws the page from the state above. A part is only drawn again when it changed, so clicks and scrolling are kept.
let drawn = {};
function changed(part, value) {
  const key = JSON.stringify(value);
  if (drawn[part] === key) return false;
  drawn[part] = key;
  return true;
}

function render() {
  const opening = $("app").hidden && !!data;
  $("gate").hidden = !!data;
  $("app").hidden = !data;
  if (opening) $("draft").focus();
  const errorBox = data ? $("error") : $("gate-error");
  errorBox.textContent = error;
  errorBox.hidden = !error;
  if (!data) return;

  $("me").textContent = localStorage.name;
  $("version").textContent = data.version;
  $("new").disabled = !!waiting;
  $("send").disabled = !$("draft").value.trim() || !!waiting;

  if (changed("models", data.models)) $("model").replaceChildren(...data.models.map((m) => el("option", "", m)));
  $("model").value = model;

  if (changed("chats", [data.chats.map((c) => [c.id, c.title]), chatId, waiting])) {
    $("chats").replaceChildren(...data.chats.map((c) => {
      const button = el("button", c.id === chatId ? "active" : "", c.title);
      button.disabled = !!waiting;
      button.onclick = () => { location.hash = String(c.id); };
      return button;
    }));
  }

  const saved = data.chats.find((c) => c.id === chatId)?.messages ?? [];
  const messages = waiting ? [...saved, { role: "user", name: localStorage.name, content: waiting }] : saved;
  $("main").className = messages.length ? "" : "start";
  if (changed("messages", [messages, waiting])) {
    const end = el("div");
    $("messages").replaceChildren(
      ...(messages.length === 0 ? [el("div", "hello", logo(64), el("h1", "", "What can I help you with?"))] : []),
      ...messages.map((m, i) => el("div", `message ${m.role}`,
        ...(m.role === "assistant" ? [el("div", "face", ...(i === messages.length - 1 ? [logo(28)] : []))] : []),
        el("div", "text", el("small", "", m.role === "assistant" ? NAME : m.name ?? ""), m.content),
      )),
      ...(waiting ? [el("div", "message assistant", el("div", "face", logo(28)),
        el("div", "text", el("small", "", NAME), el("div", "dots", el("i"), el("i"), el("i"))))] : []),
      end,
    );
    if (changed("scroll", [saved.length, chatId, waiting])) end.scrollIntoView();
  }
}

// The address says which chat is open
function readAddress() {
  chatId = Number(location.hash.slice(1)) || null;
  render();
}

document.querySelectorAll(".bot-name").forEach((span) => { span.textContent = NAME; });
$("draft").placeholder = `Message ${NAME}`;
$("gate").onsubmit = enter;
$("ask").onsubmit = send;
$("leave").onclick = leave;
$("new").onclick = () => { location.hash = ""; };
$("model").onchange = (e) => { model = e.target.value; };
$("draft").oninput = render;
window.addEventListener("hashchange", readAddress);
readAddress();
if (localStorage.code) load(); // the browser remembers the name and the code
