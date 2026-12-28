// Published sites are served to logged-out visitors, so this route must use the anonymous
// client throughout. The authenticated helpers throw when there is no signed-in user.
import { getPublishedPageBundle } from '@/lib/projects';
import { assembleFullPage } from '@/lib/page-builder';
import { etagMatches, publishedContentEtag, publishedContentHeaders } from '@/lib/user-content-headers';
import { NextRequest, NextResponse } from 'next/server';

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ projectName: string, path?: string[] }> }
) {
  const { projectName, path: segments } = await params;
  const filePath = segments ? segments.join('/') : 'index.html';
  const bundle = await getPublishedPageBundle(projectName, filePath);

  if (!bundle) {
    return new NextResponse('Project not found or not published', { status: 404 });
  }

  const file = bundle.file;

  if (!file) {
    // If it's the root and no index.html, fallback to project.html for legacy
    if (filePath === 'index.html' && bundle.html) {
      return cached(request, bundle.html, 'text/html; charset=utf-8', bundle.filesVersion, bundle.updatedAt);
    }
    return new NextResponse('File not found', { status: 404 });
  }

  let content = file.content;
  let contentType = 'text/plain';

  if (file.fileType === 'page' || file.path.endsWith('.html')) {
    const projectFiles = bundle.files.map((f) => ({
      path: f.path,
      content: f.content,
      language: f.language as 'html' | 'css' | 'javascript',
      fileType: f.fileType as 'page' | 'partial' | 'style' | 'script',
    }));
    content = assembleFullPage(file.path, projectFiles, projectName, {
      favicon: bundle.favicon,
      globalSeo: bundle.globalSeo,
      seoData: bundle.seoData,
    });
    contentType = 'text/html; charset=utf-8';
  } else if (file.fileType === 'style' || file.path.endsWith('.css')) {
    contentType = 'text/css; charset=utf-8';
  } else if (file.fileType === 'script' || file.path.endsWith('.js')) {
    contentType = 'application/javascript; charset=utf-8';
  }

  return cached(request, content, contentType, bundle.filesVersion, bundle.updatedAt);
}

function cached(request: NextRequest, content: string, contentType: string, filesVersion: number, updatedAt: number) {
  const headers = publishedContentHeaders(contentType, filesVersion, updatedAt);
  const etag = publishedContentEtag(filesVersion, updatedAt);
  if (etagMatches(request.headers.get('if-none-match'), etag)) {
    return new NextResponse(null, { status: 304, headers });
  }
  return new NextResponse(content, { headers });
}
