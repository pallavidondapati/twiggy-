import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { createApp } from './src/app.ts';
import { createRepository } from './src/db/index.ts';
import type { TwiggyRepository } from './src/db/repository.ts';
import { TwiggyService } from './src/services/twiggyService.ts';

async function startServer() {
  const port = Number(process.env.PORT ?? 3000);
  const allowedOrigins = (process.env.ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);

  let repo: TwiggyRepository | null = null;
  let dbUnavailableMessage: string | null = null;
  let app = express();

  const databaseUrl = (process.env.DATABASE_URL ?? '').trim();
  if (!databaseUrl) {
    dbUnavailableMessage =
      'DATABASE_URL must be configured in Secrets to connect to PostgreSQL.';
    console.warn(`[Twiggy Genie] ${dbUnavailableMessage} Starting server in standby mode.`);
  } else {
    try {
      repo = await createRepository({ databaseUrl, autoSeedIfEmpty: true });
      const counts = await repo.getDatasetCounts();
      console.log(
        `[Twiggy Genie] Database backend: ${repo.backend} (${counts.restaurants} restaurants, ${counts.dishes} dishes).`,
      );
      const service = new TwiggyService(repo);
      app = createApp({ service, allowedOrigins });
    } catch (error) {
      dbUnavailableMessage = 'PostgreSQL connection is currently unavailable.';
      console.error('[Twiggy Genie] Failed to initialize PostgreSQL:', error);
    }
  }

  if (!repo) {
    app.disable('x-powered-by');
    app.use(express.json({ limit: '256kb' }));
    app.get('/api/health', (_req, res) => {
      res.json({ ok: true, service: 'twiggy-genie' });
    });
    app.all(/^\/(?:api|mcp)(?:\/|$)/, (_req, res) => {
      res.status(503).json({
        error: 'DATABASE_UNAVAILABLE',
        message: dbUnavailableMessage ?? 'PostgreSQL is not configured.',
      });
    });
  }

  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get(/^(?!\/api(?:\/|$)|\/mcp(?:\/|$)).*/, (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  const server = app.listen(port, '0.0.0.0', () => {
    console.log(`[Twiggy Genie] Listening on http://0.0.0.0:${port}`);
    console.log(`[Twiggy Genie] REST API: /api/* | MCP Streamable HTTP: /mcp`);
  });

  const shutdown = async () => {
    server.close();
    if (repo) {
      await repo.close();
    }
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

process.on('unhandledRejection', (reason) => {
  console.error('[Twiggy Genie] Unhandled promise rejection (kept alive):', reason);
});

process.on('uncaughtException', (error) => {
  console.error('[Twiggy Genie] Uncaught exception (kept alive):', error);
});

startServer().catch((error) => {
  console.error('[Twiggy Genie] Failed to start:', error);
  process.exit(1);
});
