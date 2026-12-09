import type { OpenAPIHono } from '@hono/zod-openapi';
import type { AppEnv } from '../../lib/types.js';
import { registerGetInstance } from './get-instance.js';

export function registerInstanceRoutes(app: OpenAPIHono<AppEnv>): void {
  registerGetInstance(app);
}
