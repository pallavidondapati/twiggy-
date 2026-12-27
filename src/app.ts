import crypto from 'node:crypto';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Request, Response, NextFunction } from 'express';
import express from 'express';
import { z } from 'zod';
import { isTransientDbError } from './db/postgresRepository.ts';
import { createMcpHttpHandler } from './mcp/server.ts';
import { isTwiggyError } from './services/errors.ts';
import {
  isRateLimitError,
  RATE_LIMIT_USER_MESSAGE,
  runGenieChatTurn,
  type InteractionStreamFactory,
} from './services/genieChat.ts';
import {
  AddToCartInputShape,
  ApproveOrderSchema,
  CancelOrderInputShape,
  ChatMessageRequestSchema,
  EvalTokenRequestSchema,
  GetMenuInputShape,
  LoginSchema,
  PlaceOrderInputShape,
  PreviewOrderInputShape,
  SearchRestaurantsInputShape,
  SignUpSchema,
  TrackOrderInputShape,
  UpdateProfileSchema,
  ViewCartInputShape,
} from './services/schemas.ts';
import { SESSION_TTL_MS, type TwiggyService } from './services/twiggyService.ts';
import type { UserRecord } from './types.ts';

export const SESSION_COOKIE_NAME = 'twiggy_session';
export const CSRF_COOKIE_NAME = 'twiggy_csrf';
export const CSRF_HEADER_NAME = 'x-csrf-token';
const SAFE_HTTP_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

declare global {
  namespace Express {
    interface Request {
      twiggyUser?: UserRecord;
      twiggySessionToken?: string;
      twiggyAuthMethod?: 'bearer' | 'cookie';
    }
  }
}

export interface CreateAppOptions {
  service: TwiggyService;
  allowedOrigins?: string[];
  onMcpCreated?: (server: McpServer) => void;
  createInteractionStream?: InteractionStreamFactory;
}

function parseOptionalNumber(raw: unknown): number | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  const num = Number(raw);
  return Number.isFinite(num) ? num : undefined;
}

function parseOptionalBoolean(raw: unknown): boolean | undefined {
  if (raw === undefined || raw === null || raw === '') return undefined;
  if (raw === true || raw === 'true' || raw === '1') return true;
  if (raw === false || raw === 'false' || raw === '0') return false;
  return undefined;
}

function extractBearerToken(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  const token = header.slice('Bearer '.length).trim();
  return token.length > 0 ? token : null;
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    const rawVal = part.slice(eqIdx + 1).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(rawVal);
    } catch {
      out[key] = rawVal;
    }
  }
  return out;
}

function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length === 0 || bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

function generateCsrfToken(): string {
  return crypto.randomBytes(32).toString('hex');
}

function formatCookie(
  name: string,
  value: string,
  options: { httpOnly: boolean; maxAgeSeconds: number; expiresIso: string },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    'Path=/',
    'SameSite=None',
    'Secure',
    'Partitioned',
    `Max-Age=${Math.max(0, Math.floor(options.maxAgeSeconds))}`,
    `Expires=${new Date(options.expiresIso).toUTCString()}`,
  ];
  if (options.httpOnly) {
    parts.push('HttpOnly');
  }
  return parts.join('; ');
}

function setSessionCookies(
  res: Response,
  sessionToken: string,
  csrfToken: string,
  expiresAtIso: string,
): void {
  const maxAgeSeconds = Math.max(
    1,
    Math.floor((new Date(expiresAtIso).getTime() - Date.now()) / 1000),
  );
  res.setHeader('Set-Cookie', [
    formatCookie(SESSION_COOKIE_NAME, sessionToken, {
      httpOnly: true,
      maxAgeSeconds,
      expiresIso: expiresAtIso,
    }),
    formatCookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      maxAgeSeconds,
      expiresIso: expiresAtIso,
    }),
  ]);
}

function setCsrfCookie(res: Response, csrfToken: string): void {
  const maxAgeSeconds = Math.floor(SESSION_TTL_MS / 1000);
  const expiresIso = new Date(Date.now() + SESSION_TTL_MS).toISOString();
  res.append(
    'Set-Cookie',
    formatCookie(CSRF_COOKIE_NAME, csrfToken, {
      httpOnly: false,
      maxAgeSeconds,
      expiresIso,
    }),
  );
}

function clearSessionCookies(res: Response): void {
  const epochIso = '1970-01-01T00:00:00.000Z';
  res.setHeader('Set-Cookie', [
    formatCookie(SESSION_COOKIE_NAME, '', {
      httpOnly: true,
      maxAgeSeconds: 0,
      expiresIso: epochIso,
    }),
    formatCookie(CSRF_COOKIE_NAME, '', {
      httpOnly: false,
      maxAgeSeconds: 0,
      expiresIso: epochIso,
    }),
  ]);
}

function getExpectedHost(req: Request): string {
  const forwarded = req.headers['x-forwarded-host'];
  const rawForwarded = Array.isArray(forwarded) ? forwarded[0] : forwarded;
  if (rawForwarded && rawForwarded.trim()) {
    return rawForwarded.split(',')[0].trim().toLowerCase();
  }
  return String(req.headers.host ?? '').trim().toLowerCase();
}

function isOriginAllowed(req: Request, allowlist: Set<string>): boolean {
  const originHeader = req.headers.origin;
  if (!originHeader) return true;
  const origin = String(originHeader).trim();
  if (!origin || origin === 'null') return true;
  if (allowlist.has(origin)) return true;
  try {
    const parsed = new URL(origin);
    const expectedHost = getExpectedHost(req);
    return Boolean(expectedHost) && parsed.host.toLowerCase() === expectedHost;
  } catch {
    return false;
  }
}

function verifyCookieCsrf(req: Request, allowlist: Set<string>): boolean {
  if (!isOriginAllowed(req, allowlist)) {
    return false;
  }
  const cookies = parseCookies(req.headers.cookie);
  const csrfCookie = cookies[CSRF_COOKIE_NAME] ?? '';
  const headerRaw = req.headers[CSRF_HEADER_NAME];
  const csrfHeader = (Array.isArray(headerRaw) ? headerRaw[0] : headerRaw ?? '').trim();
  return timingSafeEqualStrings(csrfCookie, csrfHeader);
}

function sendError(res: Response, error: unknown): void {
  if (isTwiggyError(error)) {
    res.status(error.statusCode).json({
      error: error.code,
      message: error.message,
      ...(error.details ? { details: error.details } : {}),
    });
    return;
  }
  if (error instanceof z.ZodError) {
    res.status(400).json({
      error: 'VALIDATION_ERROR',
      message: 'Invalid request payload.',
      details: { issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
    });
    return;
  }
  if (isTransientDbError(error)) {
    console.warn(
      JSON.stringify({
        ts: new Date().toISOString(),
        scope: 'http',
        level: 'warn',
        event: 'database_temporarily_unavailable',
        code: (error as { code?: string }).code ?? 'UNKNOWN',
      }),
    );
    res.status(503).json({
      error: 'DATABASE_TEMPORARILY_UNAVAILABLE',
      message: 'The database is waking up or temporarily unreachable. Please try again.',
    });
    return;
  }
  console.error('Unhandled request error:', error);
  res.status(500).json({
    error: 'INTERNAL_ERROR',
    message: 'An unexpected error occurred.',
  });
}

export function createApp(options: CreateAppOptions) {
  const { service, allowedOrigins = [] } = options;
  const allowlist = new Set(allowedOrigins.map((o) => o.trim()).filter(Boolean));
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '256kb' }));

  // Strict origin allowlist CORS (no wildcard origins on authenticated APIs)
  app.use((req: Request, res: Response, next: NextFunction) => {
    const origin = req.headers.origin;
    if (origin && allowlist.has(origin)) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      res.setHeader(
        'Access-Control-Allow-Headers',
        'Authorization, Content-Type, Accept, Mcp-Session-Id, X-CSRF-Token, X-Requested-With',
      );
      res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  });

  // Security headers
  app.use((_req: Request, res: Response, next: NextFunction) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  // Minimal readiness endpoint
  app.get('/api/health', (_req: Request, res: Response) => {
    res.json({ ok: true, service: 'twiggy-genie' });
  });

  // Exact list of supported delivery cities derived from the live dataset (public, no login required)
  app.get('/api/meta/cities', async (_req: Request, res: Response) => {
    try {
      res.setHeader('Cache-Control', 'no-store');
      const cities = await service.listSupportedCities();
      if (!Array.isArray(cities) || cities.length === 0) {
        res.status(503).json({
          error: 'CITIES_UNAVAILABLE',
          message: 'Delivery cities are temporarily unavailable. Please try again.',
        });
        return;
      }
      res.json({ cities });
    } catch (error) {
      sendError(res, error);
    }
  });

  // Dual auth middleware: Authorization: Bearer (API/MCP) OR HttpOnly session cookie (browser SPA)
  const requireUser = async (req: Request, res: Response, next: NextFunction): Promise<void> => {
    try {
      const bearerToken = extractBearerToken(req);
      if (bearerToken) {
        req.twiggyUser = await service.authenticateToken(bearerToken);
        req.twiggySessionToken = bearerToken;
        req.twiggyAuthMethod = 'bearer';
        next();
        return;
      }

      const cookies = parseCookies(req.headers.cookie);
      const cookieToken = cookies[SESSION_COOKIE_NAME]?.trim() ?? '';
      if (!cookieToken) {
        res.status(401).json({
          error: 'UNAUTHORIZED',
          message: 'Please log in to continue.',
        });
        return;
      }

      try {
        req.twiggyUser = await service.authenticateToken(cookieToken);
      } catch (authError) {
        if (isTwiggyError(authError) && authError.statusCode === 401) {
          clearSessionCookies(res);
        }
        throw authError;
      }

      req.twiggySessionToken = cookieToken;
      req.twiggyAuthMethod = 'cookie';

      if (!SAFE_HTTP_METHODS.has(req.method.toUpperCase()) && !verifyCookieCsrf(req, allowlist)) {
        res.status(403).json({
          error: 'CSRF_VALIDATION_FAILED',
          message: 'Security verification failed. Please refresh and try again.',
        });
        return;
      }
      next();
    } catch (error) {
      sendError(res, error);
    }
  };

  // Public eval token endpoint: creates a fresh user, stores only token hash, returns raw token once
  app.post('/api/eval/token', async (req: Request, res: Response) => {
    try {
      const parsed = EvalTokenRequestSchema.parse(req.body ?? {});
      const { token } = await service.createEvalUserToken(parsed);
      res.status(201).json({ token });
    } catch (error) {
      sendError(res, error);
    }
  });

  // Account authentication (scrypt password hashing + hashed session tokens in HttpOnly cookies)
  app.post('/api/auth/signup', async (req: Request, res: Response) => {
    try {
      if (!isOriginAllowed(req, allowlist)) {
        res.status(403).json({
          error: 'CSRF_VALIDATION_FAILED',
          message: 'Cross-origin sign up request blocked.',
        });
        return;
      }
      const parsed = SignUpSchema.parse(req.body ?? {});
      const result = await service.signUp(parsed);
      const csrfToken = generateCsrfToken();
      setSessionCookies(res, result.token, csrfToken, result.expires_at);
      res.status(201).json({ ...result, csrf_token: csrfToken });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/auth/login', async (req: Request, res: Response) => {
    try {
      if (!isOriginAllowed(req, allowlist)) {
        res.status(403).json({
          error: 'CSRF_VALIDATION_FAILED',
          message: 'Cross-origin login request blocked.',
        });
        return;
      }
      const parsed = LoginSchema.parse(req.body ?? {});
      const result = await service.logIn(parsed);
      const csrfToken = generateCsrfToken();
      setSessionCookies(res, result.token, csrfToken, result.expires_at);
      res.status(200).json({ ...result, csrf_token: csrfToken });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/auth/logout', requireUser, async (req: Request, res: Response) => {
    try {
      if (req.twiggySessionToken) {
        await service.logOut(req.twiggySessionToken);
      }
      clearSessionCookies(res);
      res.status(200).json({ ok: true });
    } catch (error) {
      sendError(res, error);
    }
  });

  // Authenticated user profile & session check
  app.get('/api/me', requireUser, (req: Request, res: Response) => {
    if (req.twiggyAuthMethod === 'cookie') {
      const cookies = parseCookies(req.headers.cookie);
      let csrfToken = cookies[CSRF_COOKIE_NAME]?.trim() ?? '';
      if (!csrfToken) {
        csrfToken = generateCsrfToken();
        setCsrfCookie(res, csrfToken);
      }
      res.json({ user: service.toPublicUser(req.twiggyUser!), csrf_token: csrfToken });
      return;
    }
    res.json({ user: service.toPublicUser(req.twiggyUser!) });
  });

  app.put('/api/me', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = UpdateProfileSchema.parse(req.body ?? {});
      const result = await service.updateProfile(req.twiggyUser!, parsed);
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  // Restaurants & Search (never returns `description`)
  app.get('/api/restaurants', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(SearchRestaurantsInputShape).parse({
        q: typeof req.query.q === 'string' ? req.query.q : undefined,
        dish: typeof req.query.dish === 'string' ? req.query.dish : undefined,
        city: typeof req.query.city === 'string' ? req.query.city : undefined,
        cuisine: typeof req.query.cuisine === 'string' ? req.query.cuisine : undefined,
        veg: parseOptionalBoolean(req.query.veg),
        price_band: parseOptionalNumber(req.query.price_band),
        max_price: parseOptionalNumber(req.query.max_price),
        max_spice: parseOptionalNumber(req.query.max_spice),
        min_rating: parseOptionalNumber(req.query.min_rating),
        max_eta: parseOptionalNumber(req.query.max_eta),
        is_open: parseOptionalBoolean(req.query.is_open),
        user_lat: parseOptionalNumber(req.query.user_lat),
        user_lng: parseOptionalNumber(req.query.user_lng),
        limit: parseOptionalNumber(req.query.limit),
      });
      const result = await service.searchRestaurants(req.twiggyUser!, parsed);
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  // Menu endpoint (never returns restaurant `description`)
  app.get('/api/restaurants/:id/menu', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(GetMenuInputShape).parse({
        restaurant_id: req.params.id,
        safe_only: parseOptionalBoolean(req.query.safe_only),
        max_price: parseOptionalNumber(req.query.max_price),
        veg_only: parseOptionalBoolean(req.query.veg_only),
        user_lat: parseOptionalNumber(req.query.user_lat),
        user_lng: parseOptionalNumber(req.query.user_lng),
      });
      const menu = await service.getMenu(req.twiggyUser!, parsed.restaurant_id, {
        safe_only: parsed.safe_only,
        max_price: parsed.max_price,
        veg_only: parsed.veg_only,
        user_lat: parsed.user_lat,
        user_lng: parsed.user_lng,
      });
      res.json(menu);
    } catch (error) {
      sendError(res, error);
    }
  });

  // Cart endpoints
  app.get('/api/cart', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(ViewCartInputShape).parse({
        user_lat: parseOptionalNumber(req.query.user_lat),
        user_lng: parseOptionalNumber(req.query.user_lng),
      });
      const cart = await service.viewCart(req.twiggyUser!, parsed);
      res.json(cart);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/cart/items', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(AddToCartInputShape).parse(req.body ?? {});
      const cart = await service.addToCart(req.twiggyUser!, parsed);
      res.status(200).json(cart);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.delete('/api/cart/items/:dishId', requireUser, async (req: Request, res: Response) => {
    try {
      const dishId = z.string().trim().min(1).max(32).parse(req.params.dishId);
      const cart = await service.removeFromCart(req.twiggyUser!, dishId, {
        user_lat: parseOptionalNumber(req.query.user_lat),
        user_lng: parseOptionalNumber(req.query.user_lng),
      });
      res.json(cart);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.delete('/api/cart', requireUser, async (req: Request, res: Response) => {
    try {
      const cart = await service.clearCart(req.twiggyUser!);
      res.json(cart);
    } catch (error) {
      sendError(res, error);
    }
  });

  // Order endpoints
  app.post('/api/orders/preview', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(PreviewOrderInputShape).parse(req.body ?? {});
      const preview = await service.previewOrder(req.twiggyUser!, parsed);
      res.json(preview);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/orders/preview/active', requireUser, async (req: Request, res: Response) => {
    try {
      const preview = await service.getLatestActiveConfirmation(req.twiggyUser!);
      res.json({ preview });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/orders/approve', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = ApproveOrderSchema.parse(req.body ?? {});
      const conf = await service.approveConfirmation(
        req.twiggyUser!,
        parsed.confirmation_id,
        parsed.second_approval_total,
      );
      res.json({
        confirmation_id: conf.confirmation_id,
        approved_by_user: conf.approved_by_user_at !== null,
        approved_total: conf.approved_total,
      });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/orders/confirm', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(PlaceOrderInputShape).parse(req.body ?? {});
      const order = await service.confirmAndPlaceOrder(req.twiggyUser!, parsed);
      res.status(201).json(order);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/orders', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(PlaceOrderInputShape).parse(req.body ?? {});
      const order = await service.placeOrder(req.twiggyUser!, parsed);
      res.status(201).json(order);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/orders', requireUser, async (req: Request, res: Response) => {
    try {
      const orders = await service.listOrders(req.twiggyUser!);
      res.json({ orders });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.get('/api/orders/:id', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(TrackOrderInputShape).parse({ order_id: req.params.id });
      const order = await service.trackOrder(req.twiggyUser!, parsed.order_id);
      res.json(order);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/orders/:id/advance', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(TrackOrderInputShape).parse({ order_id: req.params.id });
      const order = await service.advanceOrderStatus(req.twiggyUser!, parsed.order_id);
      res.json(order);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/orders/:id/cancel', requireUser, async (req: Request, res: Response) => {
    try {
      const parsed = z.object(CancelOrderInputShape).parse({ order_id: req.params.id });
      const order = await service.cancelOrder(req.twiggyUser!, parsed.order_id);
      res.json(order);
    } catch (error) {
      sendError(res, error);
    }
  });

  // Genie chat history and SSE streaming endpoint
  app.get('/api/chat/history', requireUser, async (req: Request, res: Response) => {
    try {
      const messages = await service.listChatMessages(req.twiggyUser!);
      const activePreview = await service.getLatestActiveConfirmation(req.twiggyUser!);
      res.json({ messages, preview: activePreview });
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/chat/new', requireUser, async (req: Request, res: Response) => {
    try {
      const result = await service.startNewChat(req.twiggyUser!);
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.delete('/api/chat/history', requireUser, async (req: Request, res: Response) => {
    try {
      const result = await service.clearChatMessages(req.twiggyUser!);
      res.json(result);
    } catch (error) {
      sendError(res, error);
    }
  });

  app.post('/api/chat/stream', requireUser, async (req: Request, res: Response) => {
    let parsed: z.infer<typeof ChatMessageRequestSchema>;
    try {
      parsed = ChatMessageRequestSchema.parse(req.body ?? {});
    } catch (error) {
      sendError(res, error);
      return;
    }

    res.status(200);
    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const writeEvent = (payload: unknown) => {
      if (res.writableEnded || res.destroyed) return;
      res.write(`data: ${JSON.stringify(payload)}\n\n`);
    };

    try {
      await runGenieChatTurn({
        service,
        user: req.twiggyUser!,
        message: parsed.message,
        coords: { user_lat: parsed.user_lat, user_lng: parsed.user_lng },
        emit: writeEvent,
        createInteractionStream: options.createInteractionStream,
      });
    } catch (error) {
      console.error('[Twiggy Genie] Chat stream error:', error);
      if (isRateLimitError(error)) {
        writeEvent({
          type: 'error',
          code: 'RATE_LIMITED',
          message: RATE_LIMIT_USER_MESSAGE,
        });
      } else {
        const message = error instanceof Error ? error.message : 'Chat stream failed.';
        writeEvent({
          type: 'error',
          code: isTwiggyError(error) ? error.code : 'GEMINI_STREAM_ERROR',
          message,
        });
      }
    } finally {
      if (!res.writableEnded) {
        res.end();
      }
    }
  });

  // Remote Streamable HTTP MCP server at /mcp (per-user Bearer token required)
  const mcpHandler = createMcpHttpHandler(service, options.onMcpCreated);
  app.all('/mcp', requireUser, mcpHandler);

  // Global Express error handler so unexpected middleware/route errors never crash the server
  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (res.headersSent) return;
    sendError(res, err);
  });

  return app;
}
