import { handlePhotoRequest } from '@/server/photo-http';

// GET /api/bibliography-covers/<work id>/<hash>/<size>.webp (ADR 0101): one rendition of a book's or
// an article's cover (96 or 512), after the visibility check: a work on a public profile for
// everyone, any other only for the archive's staff and the account whose own profile it is on;
// 404 for everything else (src/server/photo-http.ts).
export async function GET(request: Request, context: RouteContext<'/api/bibliography-covers/[id]/[hash]/[file]'>): Promise<Response> {
  const params = await context.params;
  return handlePhotoRequest(request, params, { kind: 'bibliography' });
}
