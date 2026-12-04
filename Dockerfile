# Step 1: build the app with the Rust compiler
FROM rust:1-slim-trixie AS build
WORKDIR /app

# First only the libraries from Cargo.lock: Docker keeps them, so a change to the code does not build them again
COPY Cargo.toml Cargo.lock ./
RUN mkdir src && echo "fn main() {}" > src/main.rs && cargo build --release --locked && rm -rf src

# Then our code
COPY src src
RUN touch src/main.rs && cargo build --release --locked

# Step 2: a small Linux with only the finished app, the page and the prompt
FROM debian:trixie-slim
WORKDIR /app
COPY --from=build /app/target/release/goofy-bot ./
COPY static static
COPY prompt.md ./

# What runs when the container starts
EXPOSE 3000
CMD ["./goofy-bot"]
