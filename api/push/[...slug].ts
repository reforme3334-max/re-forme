import 'dotenv/config';
import type { IncomingMessage, ServerResponse } from 'http';
import { createPushExpressApp } from '../../server/pushRouter.ts';

const app = createPushExpressApp();

export default function handler(
  req: IncomingMessage & {
    url?: string;
    query?: Record<string, string | string[] | undefined>;
  },
  res: ServerResponse
) {
  const rawUrl = req.url || '';
  if (!rawUrl.startsWith('/api/push/')) {
    const slug = req.query?.slug;
    const pathPart = Array.isArray(slug)
      ? slug.join('/')
      : typeof slug === 'string'
      ? slug
      : '';
    const queryIdx = rawUrl.indexOf('?');
    const qs = queryIdx >= 0 ? rawUrl.slice(queryIdx) : '';
    req.url = `/api/push/${pathPart.replace(/^\/+/, '')}${qs}`;
  }
  return app(req as any, res as any);
}
