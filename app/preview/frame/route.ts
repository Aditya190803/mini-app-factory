import { NextResponse } from 'next/server'
import { PREVIEW_FRAME_CSP, previewShellHtml } from '@/lib/preview-frame'
import { userContentHeaders } from '@/lib/user-content-headers'

export function GET() {
  return new NextResponse(previewShellHtml, {
    headers: userContentHeaders('text/html; charset=utf-8', {
      // Replaces the sandbox CSP from userContentHeaders. See lib/preview-frame.ts.
      'Content-Security-Policy': PREVIEW_FRAME_CSP,
      'Cache-Control': 'no-store',
    }),
  })
}
