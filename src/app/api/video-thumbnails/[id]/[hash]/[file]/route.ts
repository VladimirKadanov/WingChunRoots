import { handlePhotoRequest } from '@/server/photo-http';

// GET /api/video-thumbnails/<id>/<hash>/full.webp (ADR 0102): the stored picture of a profile video,
// for everyone while a public profile has the video; 404 for everything else (src/server/photo-http.ts).
export async function GET(request: Request, context: RouteContext<'/api/video-thumbnails/[id]/[hash]/[file]'>): Promise<Response> {
  const params = await context.params;
  return handlePhotoRequest(request, params, { kind: 'video' });
}
