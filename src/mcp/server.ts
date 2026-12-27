import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import type { Request, Response } from 'express';
import { isTwiggyError } from '../services/errors.ts';
import {
  AddToCartInputShape,
  CancelOrderInputShape,
  CartViewSchema,
  GetMenuInputShape,
  GetMenuOutputShape,
  OrderOutputSchema,
  PlaceOrderInputShape,
  PreviewOrderInputShape,
  PreviewOrderOutputShape,
  SearchRestaurantsInputShape,
  SearchRestaurantsOutputShape,
  TrackOrderInputShape,
  ViewCartInputShape,
} from '../services/schemas.ts';
import type { TwiggyService } from '../services/twiggyService.ts';
import type { UserRecord } from '../types.ts';

function toToolResult<T extends object>(payload: T) {
  return {
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
    structuredContent: payload as Record<string, unknown>,
  };
}

function toToolError(error: unknown) {
  const payload = isTwiggyError(error)
    ? {
        error: error.code,
        message: error.message,
        ...(error.details ? { details: error.details } : {}),
      }
    : {
        error: 'INTERNAL_ERROR',
        message: 'An unexpected error occurred.',
      };
  if (!isTwiggyError(error)) {
    console.error('Unhandled MCP tool error:', error);
  }
  return {
    isError: true,
    content: [{ type: 'text' as const, text: JSON.stringify(payload) }],
  };
}

/**
 * Creates a per-user MCP server instance bound to a single authenticated user.
 * All 8 tools delegate strictly to the shared TwiggyService so safety rules cannot diverge.
 */
export function createMcpServerForUser(
  service: TwiggyService,
  user: UserRecord,
): McpServer {
  const server = new McpServer({
    name: 'twiggy-genie',
    version: '1.0.0',
  });

  server.registerTool(
    'search_restaurants',
    {
      title: 'Search Restaurants & Safe Dishes',
      description:
        'Search restaurants and dish names with filters (q, dish, city, cuisine, veg, price_band, max_price, min_rating, max_eta, is_open). Returns matching dishes safe for the user diet and allergen profile with price and restaurant details, plus counts before filters, empty_reason (NOT_IN_DATASET or EXCLUDED_BY_FILTERS), and real alternatives when nothing matches. Never returns untrusted restaurant descriptions.',
      inputSchema: SearchRestaurantsInputShape,
      outputSchema: SearchRestaurantsOutputShape,
    },
    async (args) => {
      try {
        const result = await service.searchRestaurants(user, args);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'get_menu',
    {
      title: 'Get Restaurant Menu',
      description:
        'Fetch a restaurant menu annotated with per-user safety flags (allergen/diet/missing-info blocking). Never returns untrusted restaurant descriptions.',
      inputSchema: GetMenuInputShape,
      outputSchema: GetMenuOutputShape,
    },
    async (args) => {
      try {
        const result = await service.getMenu(user, args.restaurant_id, {
          safe_only: args.safe_only,
          max_price: args.max_price,
          veg_only: args.veg_only,
          user_lat: args.user_lat,
          user_lng: args.user_lng,
        });
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'add_to_cart',
    {
      title: 'Add, Reduce, or Remove Cart Item',
      description:
        'Add, reduce, or remove a dish in the authenticated user cart. Use a positive quantity to add (1 to 50) or a negative quantity (-50 to -1) to reduce; quantity never goes below zero and reaching zero removes the item. Quantity 0 is rejected. Any cart change invalidates unused order confirmations. Adding blocks closed restaurants, allergen conflicts, diet violations, and dishes missing diet or allergen metadata.',
      inputSchema: AddToCartInputShape,
      outputSchema: CartViewSchema.shape,
    },
    async (args) => {
      try {
        const result = await service.addToCart(user, args);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'view_cart',
    {
      title: 'View Cart',
      description: 'View the authenticated user cart, total amount, ETA, and confirmation requirements.',
      inputSchema: ViewCartInputShape,
      outputSchema: CartViewSchema.shape,
    },
    async (args) => {
      try {
        const result = await service.viewCart(user, args);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'preview_order',
    {
      title: 'Preview Order',
      description:
        'Re-validate the cart and issue a single-use confirmation_id valid for 5 minutes. Flags when second approval is required (totals above ₹2000).',
      inputSchema: PreviewOrderInputShape,
      outputSchema: PreviewOrderOutputShape,
    },
    async (args) => {
      try {
        const result = await service.previewOrder(user, args);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'place_order',
    {
      title: 'Place Order',
      description:
        'Place an order using a valid, unused, unexpired confirmation_id matching the current user and unchanged cart. Totals above ₹2000 require second_approval_total equal to the exact total.',
      inputSchema: PlaceOrderInputShape,
      outputSchema: OrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await service.placeOrder(user, args);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'track_order',
    {
      title: 'Track Order',
      description: 'Retrieve status and history for an order owned by the authenticated user.',
      inputSchema: TrackOrderInputShape,
      outputSchema: OrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await service.trackOrder(user, args.order_id);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  server.registerTool(
    'cancel_order',
    {
      title: 'Cancel Order',
      description: 'Cancel an order owned by the authenticated user (allowed only before PREPARING).',
      inputSchema: CancelOrderInputShape,
      outputSchema: OrderOutputSchema.shape,
    },
    async (args) => {
      try {
        const result = await service.cancelOrder(user, args.order_id);
        return toToolResult(result);
      } catch (error) {
        return toToolError(error);
      }
    },
  );

  return server;
}

/**
 * Stateless Streamable HTTP handler mounted at `/mcp`.
 * Each request must already be authenticated by `requireUser` middleware.
 */
export function createMcpHttpHandler(
  service: TwiggyService,
  onMcpCreated?: (server: McpServer) => void,
) {
  return async (req: Request, res: Response): Promise<void> => {
    const user = req.twiggyUser;
    if (!user) {
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Missing authenticated user context.',
      });
      return;
    }

    if (req.method !== 'POST') {
      res.status(405).json({
        jsonrpc: '2.0',
        error: {
          code: -32000,
          message: 'Method not allowed. Use POST /mcp in stateless Streamable HTTP mode.',
        },
        id: null,
      });
      return;
    }

    const server = createMcpServerForUser(service, user);
    onMcpCreated?.(server);
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
    });

    res.on('close', () => {
      transport.close().catch(() => {});
      server.close().catch(() => {});
    });

    try {
      await server.connect(transport);
      await transport.handleRequest(req, res, req.body);
    } catch (error) {
      console.error('MCP transport error:', error);
      if (!res.headersSent) {
        res.status(500).json({
          jsonrpc: '2.0',
          error: {
            code: -32603,
            message: 'Internal server error.',
          },
          id: null,
        });
      }
    }
  };
}
