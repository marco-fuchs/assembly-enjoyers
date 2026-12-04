# Goofy Bot

A small chat app: one page, one backend file, one database table. Built with Rust and PostgreSQL.

| File | What it is |
| --- | --- |
| `static/` | The frontend: the page you see (`index.html`, `app.js`, `style.css`, `icon.svg`) |
| `src/main.rs` | The backend: serves the page, saves the chats and asks the model |
| `prompt.md` | What the bot is and how it answers |
| `docker-compose.yml` | Starts the app and its database on your laptop, with Docker |
| `Cargo.toml` | The libraries, and the version of the app |
| `Dockerfile` | The recipe for the package |
| `.github/workflows/` | The pipeline: checks for a pull request |

## Settings

| Setting | Value |
| --- | --- |
| `DATABASE_URL` | The address of your database. Your host gives it to you |
| `LLM_BASE_URL` | Where the model runs. On your laptop: Ollama. Online: from your lecturer, without a slash at the end |
| `LLM_API_KEY` | On your laptop: any word. Online: the real key from your lecturer, only on your host, never in Git |
| `LLM_MODEL` | On your laptop: a model from `ollama ls`. Online: from your lecturer |
| `ACCESS_CODE` | A code that your group chooses. Everyone who wants to chat needs it |
| `CLAUDE_API_KEY` | Optional. A key from the Claude Console. When it is set, the model drop-down also offers `claude-opus-5-5`. Only on your host, never in Git |

## Run it on your laptop

[Ollama](https://ollama.com/download) must be running. For the first two ways, [Docker Desktop](https://www.docker.com/products/docker-desktop/) too. To run the app outside Docker, you need [Rust](https://rustup.rs).

Open a terminal in this folder. Get the model and make your `.env`:

```bash
ollama pull qwen3.5:0.8b
cp .env.example .env
```

**Everything in Docker:** the app and its database.

```bash
docker compose up --build
```

**Only the database in Docker:** the app runs directly on your laptop. You see your changes right away.

```bash
docker compose up -d db
cargo run
```

The first `cargo run` builds everything and takes a few minutes. After a change to `src/main.rs`, stop it and run it again. A change in `static/` or `prompt.md` only needs a reload of the page.

**No Docker at all:** Docker is a big download. You do not have it? Then the database runs inside the project, with [PGlite](https://pglite.dev). It needs [Node.js](https://nodejs.org). Start the database in one terminal, and the app in a second one:

```bash
npx -y -p @electric-sql/pglite@0.6 -p @electric-sql/pglite-socket@0.3 pglite-server --db=.data --port=5433
cargo run
```

Your chats are kept in the folder `.data`. Start it only once at a time. When you stop it, it may print an error: that is fine.

Open http://localhost:3000. The access code is `change-me`. Stop the app with `Ctrl` + `C`, and before you change from one way to the other, also run `docker compose down`. Your chats stay.
