import { Hono } from "hono";
import { handle } from "hono/aws-lambda";
import { Surreal } from "surrealdb";

export interface SurrealEnvConfig {
  url: string;
  user: string;
  pass: string;
  ns: string;
  db: string;
}

export interface DbLike {
  connect(url: string): Promise<unknown>;
  signin(creds: { username: string; password: string }): Promise<unknown>;
  use(target: { namespace: string; database: string }): Promise<unknown>;
  query(sql: string): Promise<unknown>;
  create(thing: string, data: Record<string, unknown>): Promise<unknown>;
  select(thing: string): Promise<unknown>;
  delete(thing: string): Promise<unknown>;
}

export function loadSurrealEnv(env: Record<string, string | undefined>): SurrealEnvConfig {
  const url = env.SURREALDB_URL?.trim();
  const user = env.SURREALDB_USER?.trim() || "root";
  const pass = env.SURREALDB_PASS?.trim();
  const ns = env.SURREALDB_NS?.trim() || "app";
  const db = env.SURREALDB_DB?.trim() || "main";

  if (!url) {
    throw new Error("Missing required environment variable: SURREALDB_URL");
  }
  if (!pass) {
    throw new Error("Missing required environment variable: SURREALDB_PASS");
  }
  return { url, user, pass, ns, db };
}

export function createApp(env: Record<string, string | undefined> = process.env, injectedDb?: DbLike) {
  const app = new Hono();
  let dbPromise: Promise<DbLike> | null = null;

  async function getDb(): Promise<DbLike> {
    if (!dbPromise) {
      dbPromise = (async () => {
        const cfg = loadSurrealEnv(env);
        const client: DbLike = injectedDb ?? (new Surreal() as unknown as DbLike);
        await client.connect(cfg.url);
        await client.signin({ username: cfg.user, password: cfg.pass });
        await client.use({ namespace: cfg.ns, database: cfg.db });
        return client;
      })().catch((err) => {
        // Reset cached promise so subsequent invocations retry cleanly instead of crashing the Lambda
        dbPromise = null;
        throw err;
      });
    }
    return dbPromise;
  }

  app.get("/health", async (c) => {
    try {
      const db = await getDb();
      await db.query("INFO FOR DB;");
      return c.json({ status: "ok", storage: "tikv-surrealdb" }, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Database unreachable";
      return c.json({ status: "degraded", error: message }, 503);
    }
  });

  app.post("/users", async (c) => {
    let body: Record<string, unknown>;
    try {
      body = (await c.req.json()) as Record<string, unknown>;
    } catch {
      return c.json({ error: "Invalid JSON request body" }, 400);
    }
    if (!body || typeof body.email !== "string" || !body.email.includes("@")) {
      return c.json({ error: "Field 'email' must be a valid email string" }, 400);
    }
    try {
      const db = await getDb();
      const created = await db.create("user", {
        email: body.email.trim().toLowerCase(),
        name: typeof body.name === "string" ? body.name.trim() : "",
        createdAt: new Date().toISOString(),
      });
      return c.json(created, 201);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to create user";
      return c.json({ error: message }, 500);
    }
  });

  app.get("/users", async (c) => {
    try {
      const db = await getDb();
      const users = await db.select("user");
      return c.json(users, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to fetch users";
      return c.json({ error: message }, 500);
    }
  });

  app.get("/users/:id", async (c) => {
    const id = c.req.param("id").trim();
    if (!/^[a-zA-Z0-9_:-]+$/.test(id)) {
      return c.json({ error: "Invalid user id" }, 400);
    }
    try {
      const db = await getDb();
      const record = await db.select(id.includes(":") ? id : `user:${id}`);
      if (!record) return c.json({ error: "User not found" }, 404);
      return c.json(record, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to fetch user";
      return c.json({ error: message }, 500);
    }
  });

  app.delete("/users/:id", async (c) => {
    const id = c.req.param("id").trim();
    if (!/^[a-zA-Z0-9_:-]+$/.test(id)) {
      return c.json({ error: "Invalid user id" }, 400);
    }
    try {
      const db = await getDb();
      const deleted = await db.delete(id.includes(":") ? id : `user:${id}`);
      return c.json({ deleted }, 200);
    } catch (error) {
      const message = error instanceof Error ? error.message : "Failed to delete user";
      return c.json({ error: message }, 500);
    }
  });

  return app;
}

export const app = createApp();
export const handler = handle(app);
export default app;
