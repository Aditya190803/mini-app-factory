/**
 * The editor preview document.
 *
 * Loaded by the sandboxed iframe in the editor (`allow-scripts`, no
 * `allow-same-origin`). That attribute gives the frame an opaque origin, so
 * generated scripts cannot read the app's storage or call its APIs with the
 * user's cookies. The frame is a real navigation, not srcdoc, so it does not
 * inherit the app's script-src.
 *
 * CSP `sandbox` is intentionally not set here. Combined with
 * `frame-ancestors 'self'` it would make 'self' the opaque origin and the
 * editor could not embed the frame. Framing by other sites is still refused
 * by `frame-ancestors 'self'`. The shell refuses to write HTML unless
 * `window.origin` is the opaque `"null"`, so opening this URL directly, or
 * framing it without the sandbox attribute, does not run generated markup
 * on the app origin.
 */
export const PREVIEW_FRAME_PATH = '/preview/frame'

export const PREVIEW_SANDBOX = [
  'allow-scripts',
  'allow-forms',
  'allow-popups',
  'allow-popups-to-escape-sandbox',
  'allow-modals',
].join(' ')

export const PREVIEW_FRAME_CSP = "frame-ancestors 'self'"

export const previewShellHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="robots" content="noindex">
<title>Preview</title>
</head>
<body>
<p>The preview runs inside the editor.</p>
<script>
(function () {
  if (window.parent === window || window.origin !== 'null') return;
  window.addEventListener('message', function (event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || data.type !== 'render-html' || typeof data.html !== 'string') return;
    document.open();
    document.write(data.html);
    document.close();
  });
  window.parent.postMessage({ type: 'preview-shell-ready' }, '*');
})();
</script>
</body>
</html>
`
